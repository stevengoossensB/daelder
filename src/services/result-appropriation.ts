import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { appropriatesResult } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { ResultAppropriationError, type ResultAppropriationErrorCode, buildResultAppropriation, isPaidInCapital } from '@/core/result-appropriation';
import { fiscalYearClosings, ledgerAccounts, manualEntries } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { bookkeepingStart } from './closing';
import { type Ctx, ServiceError } from './context';
import { loadProfile, missingAccount } from './legal-form';
import { type ManualEntry, manualEntryView } from './manual-entries';
import { todayInNetherlands } from './reports';
import { mutate, parseInput, read } from './run';
import { ALWAYS, appropriateWith, creditOn } from './unappropriated-result';

/**
 * Appropriating the result of a bv (PLAN.md fase 11, B86, B117). The closing of a year puts the result on
 * "Onverdeeld resultaat"; after the decision of the shareholders this prepares a memoriaal draft that divides it
 * over reserves and dividend. Nothing is booked here: the user checks the draft and makes it final in the app.
 */

const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);
const cents = z.number().int().min(0).max(1e13);

export const createResultAppropriationDraftInput = z
  .object({
    /** The fiscal year the decision is about. */
    year,
    /** The date of the decision: the date of the draft. */
    date: z.iso.date(),
    /** Gross dividend on which 15% dividend tax is withheld. */
    dividendWithTaxCents: cents.default(0),
    /** Dividend without withholding, to a parent company (B86). */
    dividendWithoutTaxCents: cents.default(0),
    /** Amounts for specific reserves. What is left goes to Overige reserves; a loss or a shortage comes from it. */
    reserves: z.array(z.object({ ledgerAccountId: z.uuid(), amountCents: cents.min(1) }).strict()).max(20).default([]),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

const MESSAGES: Record<ResultAppropriationErrorCode, string> = {
  nothing_to_appropriate: 'Er is geen resultaat om te bestemmen en er is geen dividend ingevuld.',
  invalid_amount: 'Een bedrag van de resultaatbestemming is ongeldig.',
  invalid_reserve: 'Onverdeeld resultaat is geen reserve. Kies een andere rekening.',
};

async function appropriationAccounts(tx: Tx, ctx: Ctx) {
  if (!appropriatesResult(await loadProfile(tx, ctx.administrationId))) throw new ServiceError('validation', 'Resultaatbestemming bestaat alleen bij een bv.');
  const rows = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.administrationId, ctx.administrationId));
  const role = (r: string, name: string) => {
    const a = rows.find((x) => x.systemRole === r);
    if (!a) throw missingAccount(name, rows.some((x) => x.systemRole === 'equity'));
    return a;
  };
  return {
    rows,
    unappropriated: role('equity', 'Onverdeeld resultaat'),
    otherReserves: role('other_reserves', 'Overige reserves'),
    dividendPayable: role('dividend_payable', 'Te betalen dividend'),
    dividendTaxPayable: role('dividend_tax_payable', 'Te betalen dividendbelasting'),
  };
}
type Accounts = Awaited<ReturnType<typeof appropriationAccounts>>;

/** Whether the result of the year can be on the account: the year is closed, or lies before the bookkeeping. */
async function yearIsDone(tx: Tx, ctx: Ctx, y: number): Promise<boolean> {
  const [closing] = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, y), isNull(fiscalYearClosings.reopenedAt)));
  if (closing) return true;
  const start = await bookkeepingStart(tx, ctx);
  return start !== null && `${y}-12-31` < start;
}

/** A memoriaal draft that already books on Onverdeeld resultaat: a second one would divide the result twice. */
async function openDraft(tx: Tx, ctx: Ctx, a: Accounts): Promise<string | null> {
  const [draft] = await tx
    .select({ id: manualEntries.id })
    .from(manualEntries)
    .where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.status, 'draft'), sql`${manualEntries.lines} @> ${JSON.stringify([{ ledgerAccountId: a.unappropriated.id }])}::jsonb`))
    .limit(1);
  return draft?.id ?? null;
}

export interface ResultAppropriationStart {
  year: number;
  /** Whether the year is closed; before that there is nothing to appropriate. */
  yearClosed: boolean;
  /** What is left on Onverdeeld resultaat for this year and earlier ones: positive is profit. The draft divides this. */
  resultCents: number;
  /** Set when this result can only be appropriated together with this later year (resultCents is then of both); a draft for `year` is refused. */
  appropriateWithYear: number | null;
  otherReservesCents: number;
  /** The accounts a part of the result can go to, besides Overige reserves. */
  reserves: { id: string; code: string; name: string }[];
  /** A draft that is waiting to be made final. */
  draftId: string | null;
}

/** What the form for the appropriation starts with. MCP clients read the same from get_balance_sheet and list_ledger_accounts. */
export async function getResultAppropriation(ctx: Ctx, input: { year: number }): Promise<ResultAppropriationStart> {
  const q = parseInput(z.object({ year }).strict(), input);
  return read(ctx, async (tx) => {
    const a = await appropriationAccounts(tx, ctx);
    const together = await appropriateWith(tx, ctx, a.unappropriated.id, q.year);
    return {
      year: q.year,
      yearClosed: await yearIsDone(tx, ctx, q.year),
      resultCents: await creditOn(tx, ctx, a.unappropriated.id, ALWAYS, together ?? q.year),
      appropriateWithYear: together,
      otherReservesCents: await creditOn(tx, ctx, a.otherReserves.id, ALWAYS, q.year),
      reserves: a.rows
        .filter((x) => x.type === 'equity' && !x.archivedAt && x.id !== a.unappropriated.id && x.id !== a.otherReserves.id && !isPaidInCapital(x))
        .sort((x, y) => (x.code < y.code ? -1 : 1))
        .map((x) => ({ id: x.id, code: x.code, name: x.name })),
      draftId: await openDraft(tx, ctx, a),
    };
  });
}

/** Prepares the memoriaal draft of the appropriation on the date of the decision. */
export async function createResultAppropriationDraft(ctx: Ctx, input: z.input<typeof createResultAppropriationDraftInput>): Promise<ManualEntry> {
  const { idempotencyKey: key, ...data } = parseInput(createResultAppropriationDraftInput, input);
  return mutate(ctx, { action: 'result_appropriation.create_draft', entityType: 'manual_entry', input: data, idempotencyKey: key }, async (tx) => {
    const a = await appropriationAccounts(tx, ctx);
    // One at a time, so that two calls cannot both find no draft.
    await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, a.unappropriated.id))).for('no key update');
    if (!(await yearIsDone(tx, ctx, data.year))) throw new ServiceError('validation', `Sluit eerst boekjaar ${data.year} af; daarna staat het resultaat op ${a.unappropriated.name}.`);
    if (data.date <= `${data.year}-12-31`) throw new ServiceError('validation', `Het besluit over het resultaat van ${data.year} valt na dat boekjaar.`);
    if (data.date > todayInNetherlands()) throw new ServiceError('validation', 'De datum van het besluit ligt in de toekomst.');
    if (await openDraft(tx, ctx, a)) throw new ServiceError('conflict', `Er staat al een memoriaalconcept dat op ${a.unappropriated.name} boekt. Maak dat definitief of verwijder het eerst.`);
    for (const r of data.reserves) {
      const account = a.rows.find((x) => x.id === r.ledgerAccountId);
      if (!account || account.type !== 'equity' || account.archivedAt) throw new ServiceError('validation', 'Kies voor een reserve een rekening van het eigen vermogen.');
      if (isPaidInCapital(account)) throw new ServiceError('validation', `${account.code} ${account.name} is wat aandeelhouders hebben ingebracht; winst gaat daar niet heen. Voor nieuwe aandelen ten laste van een reserve is een notariële akte nodig; boek dat daarna met een memoriaal.`);
    }
    const together = await appropriateWith(tx, ctx, a.unappropriated.id, data.year);
    if (together !== null) throw new ServiceError('conflict', `Op ${a.unappropriated.name} is al geboekt nadat boekjaar ${data.year + 1} was afgelopen. Bestem wat er nog staat via boekjaar ${together}. Gaat het besluit maar over een deel, pas dan de bedragen in dat concept aan.`);
    const resultCents = await creditOn(tx, ctx, a.unappropriated.id, data.date, data.year);
    // Something booked after the decision would be divided a second time.
    if (resultCents !== (await creditOn(tx, ctx, a.unappropriated.id, ALWAYS, data.year))) {
      throw new ServiceError('conflict', `Na ${data.date.split('-').reverse().join('-')} is er al op ${a.unappropriated.name} geboekt, bijvoorbeeld een eerdere bestemming. Kies een latere datum, of boek die eerst tegen.`);
    }
    const reservesBefore = await creditOn(tx, ctx, a.otherReserves.id, data.date, data.year);
    let built: ReturnType<typeof buildResultAppropriation>;
    try {
      built = buildResultAppropriation({
        resultCents,
        dividendWithTaxCents: data.dividendWithTaxCents,
        dividendWithoutTaxCents: data.dividendWithoutTaxCents,
        reserves: data.reserves.map((r) => ({ accountId: r.ledgerAccountId, amountCents: r.amountCents })),
        accounts: { unappropriated: a.unappropriated.id, otherReserves: a.otherReserves.id, dividendPayable: a.dividendPayable.id, dividendTaxPayable: a.dividendTaxPayable.id },
      });
    } catch (e) {
      if (e instanceof ResultAppropriationError) throw new ServiceError('validation', MESSAGES[e.code]);
      throw e;
    }
    const lines = built.lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description ?? null, vatCodeId: null, salesInvoiceId: null, purchaseDocumentId: null }));
    const [row] = await tx
      .insert(manualEntries)
      .values({ administrationId: ctx.administrationId, date: data.date, description: `Resultaatbestemming ${data.year}`, lines, createdByUserId: ctx.userId, createdVia: ctx.source })
      .returning();
    if (!row) throw new Error('manual entry insert returned nothing');

    const warnings: { code: string; message: string }[] = [];
    const dividend = data.dividendWithTaxCents + data.dividendWithoutTaxCents;
    if (dividend > 0 && reservesBefore + built.otherReservesCents < 0) {
      warnings.push({ code: 'dividend_exceeds_reserves', message: `Na dit dividend staat ${a.otherReserves.name} ${formatEuro(-(reservesBefore + built.otherReservesCents))} onder nul. Een bv mag niet uitkeren wat ze volgens de wet of de statuten moet aanhouden, en het bestuur moet de uitkering goedkeuren. Overleg met je boekhouder.` });
    }
    if (data.dividendWithTaxCents > 0) {
      warnings.push({ code: 'dividend_tax_due', message: `Er is ${formatEuro(built.dividendTaxCents)} dividendbelasting ingehouden: 15%, naar beneden afgerond op hele euro's zoals in de aangifte. Aangifte en betaling moeten binnen een maand nadat het dividend beschikbaar is gesteld; dat doe je buiten Daelder.` });
    }
    if (data.dividendWithoutTaxCents > 0) {
      warnings.push({ code: 'dividend_without_tax', message: 'Dividend zonder inhouding kan meestal alleen aan een Nederlandse moeder-bv met minstens 5% van de aandelen. Daelder controleert dat niet.' });
    }
    return { result: await manualEntryView(tx, ctx, row, warnings), entityId: row.id, summary: { year: data.year, resultCents, dividendCents: dividend, dividendTaxCents: built.dividendTaxCents } };
  });
}
