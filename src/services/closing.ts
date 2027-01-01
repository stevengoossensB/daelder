import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isAppropriation } from '@/core/belgium/appropriation';
import { vatPeriodName, vatPeriodsToClose } from '@/core/belgium/periods';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { VatClosingError, buildVatClosing, buildYearClosing, quarterOf, quarterRange, quartersToClose, shiftDate } from '@/core/vat-closing';
import { DistributionError, MAX_PARTNERS, type PartnerAccountRef, type PartnerAmount, type PartnerBalance, buildPartnershipClosing } from '@/core/partners';
import { today } from '@/core/today';
import { insertJournalEntry } from '@/db/journal-store';
import { fiscalYearClosings, journalEntries, periodLocks, profitDistributions, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { loadVatPeriods } from './belgium/periods';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf, requireCountry } from './country';
import { loadProfile } from './legal-form';
import { type Partner, loadDistribution, loadPartnerAccounts, loadPartners, loadYearShares } from './partners';
import { mutate, parseInput, read } from './run';
import {
  type ChosenCorrections,
  type CorrectionChoice,
  type LoadedCorrections,
  type OpenCorrectionGroup,
  type VatLineRow,
  chooseCorrections,
  correctionChoicesInput,
  correctionGroupSchema,
  declareCorrections,
  firstQuarterWithoutReturn,
  loadDeclaredCorrections,
  loadOpenCorrections,
  openCorrectionGroupSchema,
  quarterLabel,
  toClosingLine,
} from './vat-corrections';
import { loadVatPeriod, requireVatReturns } from './vat-period';
import { type VatReturnRow, assertFilingDate, findRegularReturn, loadVatAccounts, lockPeriods, storedReturn, systemAccount, vatReturnCounts, vatReturnPartsSchema, vatReturnRubricsSchema } from './vat-return';
import { loadSupplementState, openSupplementSchema, rubric3bSchema, vatSupplementSchema } from './vat-supplement';

/**
 * Closing a VAT quarter and a fiscal year (PLAN.md 5.6, SPEC 11; B9, B30, B32). Not available via
 * MCP (PLAN.md 8). Each closing runs in one transaction that starts with
 * `app.lock_periods_for_closing()`, so no booking runs while the period is being closed. Reopening is in
 * reopen.ts (owner role, script only); a reopened closing and its released lock no longer count here.
 * A Belgian administration closes its VAT periods in belgium/closing.ts and its fiscal year here.
 */

const ONLY = 'Een btw-kwartaal met rubrieken';

const idempotencyKey = z.string().min(1).max(200).optional();
const year = z.number().int().min(FIRST_ENTRY_YEAR).max(2999);

export const closingBlockersSchema = z.object({
  /** Unprocessed bank transactions in the period, also of archived bank accounts. */
  unprocessedBankTransactions: z.number().int(),
  /** Draft purchase documents dated (invoice or delivery date) in the period, or without any date (B40). */
  draftPurchaseDocuments: z.number().int(),
  /** The quarter before this one is not closed yet (quarters close in order, B32). */
  previousQuarterOpen: z.object({ year: z.number().int(), quarter: z.number().int() }).nullable(),
  /** The quarter has not ended yet. */
  notEnded: z.boolean(),
  /** The quarter lies before the start of the bookkeeping. */
  beforeBookkeepingStart: z.boolean(),
  /** Postings on the VAT accounts without rubric: the return would not match the ledger. */
  vatAccountsMismatch: z.boolean(),
  /** Not blocking (B40): draft sales invoices dated in the period; they can still be re-dated. */
  draftSalesInvoices: z.number().int(),
  /** Not blocking (B40): draft memoriaal entries dated in the period. */
  draftManualEntries: z.number().int(),
});
export type ClosingBlockers = z.infer<typeof closingBlockersSchema>;

export const vatQuarterSchema = z.object({
  year: z.number().int(),
  quarter: z.number().int(),
  periodStart: z.string(),
  periodEnd: z.string(),
  /** Set when the quarter is closed. */
  vatReturnId: z.uuid().nullable(),
  closed: z.boolean(),
  /** The return (exact and rounded per rubric, B9); for an open quarter what closing would file. */
  vatReturn: vatReturnRubricsSchema.nullable(),
  /** Rounded amount to pay (negative: to receive), as booked on Btw-afdracht. */
  payableCents: z.number().int().nullable(),
  /** Rounded minus exact: booked on Afrondingsverschillen btw-aangifte. */
  roundingCents: z.number().int().nullable(),
  journalEntryId: z.uuid().nullable(),
  filedOn: z.string().nullable(),
  closedAt: z.string().nullable(),
  blockers: closingBlockersSchema.nullable(),
  canClose: z.boolean(),
  /**
   * The start of the bookkeeping used for closing: the earliest of the setting and the first entry
   * (B40). Quarters before it need no return; null when nothing is booked and no start is set.
   */
  bookkeepingStart: z.string().nullable(),
  parts: vatReturnPartsSchema.nullable().describe('Exact per rubriek: het kwartaal zelf en de meegenomen correcties op eerdere kwartalen, samen vatReturn. Null als er geen aangifte is, of als ze is afgesloten voordat Daelder correcties bijhield.'),
  waitingCorrections: z
    .array(openCorrectionGroupSchema.extend({ choiceNeeded: z.boolean().describe('Bij het afsluiten kiest de gebruiker of deze correcties meegaan.') }))
    .describe('Alleen bij het eerste kwartaal zonder aangifte: de open correcties per eerder, afgesloten kwartaal. Met choiceNeeded tellen ze niet mee in vatReturn zolang er niet is gekozen.'),
  includedCorrections: z.array(correctionGroupSchema).describe('Alleen bij een afgesloten kwartaal: de correcties op eerdere kwartalen die in deze aangifte zijn meegenomen.'),
  openCorrections: openCorrectionGroupSchema.nullable().describe('Alleen bij een afgesloten kwartaal: de correcties op dit kwartaal die nog in geen aangifte of suppletie staan.'),
  supplement: openSupplementSchema.nullable().describe('Alleen bij een afgesloten kwartaal met openCorrections waarvan iets in een aangifte komt (verdict supplement of may_join): de cijfers voor het suppletieformulier als de suppletie nu wordt gemaakt, met al die correcties. Nog niet vastgelegd.'),
  supplements: z.array(vatSupplementSchema).describe('De suppleties over dit kwartaal die zijn afgesloten, oudste eerst.'),
  rubric3b: rubric3bSchema.nullable().describe('Alleen als een correctie rubriek 3b van dit kwartaal verandert: 3b zoals aangegeven en zoals het moet zijn, voor de brief aan het Central Liaison Office. Een 3b-bedrag komt nooit in een latere aangifte.'),
});
export type VatQuarter = z.infer<typeof vatQuarterSchema>;

export const fiscalYearClosingSchema = z.object({
  id: z.uuid(),
  year: z.number().int(),
  /** Profit (positive) or loss of the year, as in its profit and loss. */
  resultCents: z.number().int(),
  /** Result of earlier years in the opening balance of an imported year, closed along with it (B79). */
  priorYearsResultCents: z.number().int(),
  privateCents: z.number().int(),
  journalEntryId: z.uuid().nullable(),
  closedAt: z.string(),
  /** Only in a vof or maatschap: the result of the closing (with that of earlier years) per partner. */
  distribution: z.array(z.object({ partnerId: z.uuid(), name: z.string(), amountCents: z.number().int(), profitSharePpm: z.number().int() })).optional(),
});
export type FiscalYearClosing = z.infer<typeof fiscalYearClosingSchema>;

// ===== Helpers =====

/**
 * Whether `date` lies in a lock of one of the given kinds. The period of an XAF import counts as
 * VAT-closed (B39): its VAT was filed by the earlier package, and the database keeps it read-only (B33).
 */
export async function isLocked(tx: Tx, ctx: Ctx, date: string, kinds: ('vat' | 'full')[]): Promise<boolean> {
  const r = await tx.execute<{ n: number }>(sql`
    select (select count(*)::int from period_locks
             where administration_id = ${ctx.administrationId} and released_at is null and kind in (${sql.join(kinds.map((k) => sql`${k}`), sql`, `)})
               and ${date}::date between start_date and end_date)
         + (case when ${kinds.includes('vat')} then
              (select count(*)::int from ledger_imports
                where administration_id = ${ctx.administrationId} and ${date}::date between period_start and period_end)
            else 0 end) as n`);
  return (r.rows[0]?.n ?? 0) > 0;
}

/**
 * Whether every day of [from, to] lies in a VAT or full lock, in an imported period (B39) or before the
 * start of the bookkeeping (N2, B60): an imported year that starts mid-quarter is covered that way.
 */
async function isCovered(tx: Tx, ctx: Ctx, from: string, to: string, start: string | null): Promise<boolean> {
  const r = await tx.execute<{ covered: boolean }>(sql`
    select coalesce((select range_agg(daterange(s, e, '[]')) from (
        select start_date as s, end_date as e from period_locks
         where administration_id = ${ctx.administrationId} and released_at is null and kind in ('vat', 'full')
        union all
        select period_start, period_end from ledger_imports where administration_id = ${ctx.administrationId}
        union all
        select '-infinity'::date, ${start}::date - 1 where ${start}::date is not null
      ) x) @> daterange(${from}::date, ${to}::date, '[]'), false) as covered`);
  return r.rows[0]?.covered === true;
}

/**
 * The start of the bookkeeping: the earliest of the setting and the first journal entry (an XAF import
 * moves the setting past the imported year, but that year is still part of the books). Null: nothing
 * booked and no setting.
 */
export async function bookkeepingStart(tx: Tx, ctx: Ctx): Promise<string | null> {
  const r = await tx.execute<{ d: string | null }>(sql`
    select least((select bookkeeping_start_date from administrations where id = ${ctx.administrationId}),
                 (select least(min(date), min(vat_date)) from journal_entries where administration_id = ${ctx.administrationId}))::text as d`);
  return r.rows[0]?.d ?? null;
}

/** A closing that was reopened since no longer answers a repeated call with the same idempotency key. */
async function yearClosingCounts(tx: Tx, c: FiscalYearClosing): Promise<boolean> {
  const rows = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.id, c.id), isNull(fiscalYearClosings.reopenedAt)));
  return rows.length > 0;
}

interface QuarterComputation {
  closing: ReturnType<typeof buildVatClosing> | null;
  blockers: ClosingBlockers;
  /** The open corrections on earlier quarters, and which of them are in `closing`. */
  waiting: LoadedCorrections<OpenCorrectionGroup>[];
  chosen: ChosenCorrections;
}

/**
 * What closing the quarter would file: its own entries, without those that correct another quarter, plus the
 * corrections that go along (B251). Corrections wait for the first quarter without a return only.
 */
async function computeQuarter(tx: Tx, ctx: Ctx, y: number, q: number, choices: readonly CorrectionChoice[] = []): Promise<QuarterComputation> {
  const { start, end } = quarterRange(y, q);
  const accounts = await loadVatAccounts(tx, ctx);
  const counts = await periodCounts(tx, ctx, start, end);
  const startDate = await bookkeepingStart(tx, ctx);
  const prevEnd = shiftDate(start, -1);
  const prev = quarterOf(prevEnd);
  const previousOpen = startDate !== null && startDate <= prevEnd && !(await isLocked(tx, ctx, prevEnd, ['vat', 'full']));

  const first = await firstQuarterWithoutReturn(tx, ctx.administrationId);
  const waiting = first?.start === start ? await loadOpenCorrections(tx, ctx.administrationId) : [];
  const chosen = chooseCorrections(waiting, choices);
  const lines = await tx.execute<VatLineRow>(sql`
    select l.amount_cents::text as amount_cents, l.vat_rubric, l.vat_component, a.system_role
      from journal_entries e
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where e.administration_id = ${ctx.administrationId} and e.vat_date between ${start}::date and ${end}::date
       and (l.vat_rubric is not null or a.system_role in ('vat_payable', 'vat_receivable'))
       and not exists (select 1 from vat_corrections c where c.administration_id = e.administration_id and c.entry_id = e.id)
       and not exists (select 1 from vat_returns s where s.administration_id = e.administration_id and s.id = e.vat_return_id and s.kind = 'supplement')
       and not app.is_vat_transfer(e.administration_id, e.id)`);
  let closing: QuarterComputation['closing'] = null;
  let mismatch = false;
  try {
    closing = buildVatClosing({
      accounts,
      lines: lines.rows.map(toClosingLine),
      corrections: chosen.along.flatMap((c) => c.lines),
    });
  } catch (e) {
    if (!(e instanceof VatClosingError)) throw e;
    mismatch = true;
  }
  return {
    closing,
    waiting,
    chosen,
    blockers: {
      unprocessedBankTransactions: counts.bank,
      draftPurchaseDocuments: counts.drafts,
      previousQuarterOpen: previousOpen ? { year: prev.year, quarter: prev.quarter } : null,
      notEnded: end >= today(),
      beforeBookkeepingStart: startDate !== null && end < startDate,
      vatAccountsMismatch: mismatch,
      draftSalesInvoices: counts.draftSales,
      draftManualEntries: counts.draftManual,
    },
  };
}

/**
 * What blocks closing a period (B32, B40): unprocessed bank transactions in it (also of archived bank
 * accounts) and draft purchase documents dated in it or without any date. Draft sales invoices and
 * memoriaal entries are counted but do not block: they can be re-dated, and the database refuses a
 * date in a closed period when they are finalized or posted.
 */
export async function periodCounts(tx: Tx, ctx: Ctx, start: string, end: string): Promise<{ bank: number; drafts: number; draftSales: number; draftManual: number }> {
  const r = await tx.execute<{ bank: number; drafts: number; draft_sales: number; draft_manual: number }>(sql`
    select
      (select count(*)::int from bank_transactions t
        where t.administration_id = ${ctx.administrationId} and t.journal_entry_id is null and t.duplicate_of_id is null
          and t.booking_date between ${start}::date and ${end}::date) as bank,
      (select count(*)::int from purchase_documents d
        where d.administration_id = ${ctx.administrationId} and d.status = 'draft'
          and (d.invoice_date between ${start}::date and ${end}::date or d.delivery_date between ${start}::date and ${end}::date
               or (d.invoice_date is null and d.delivery_date is null))) as drafts,
      (select count(*)::int from sales_invoices s
        where s.administration_id = ${ctx.administrationId} and s.status = 'draft'
          and s.invoice_date between ${start}::date and ${end}::date) as draft_sales,
      (select count(*)::int from manual_entries m
        where m.administration_id = ${ctx.administrationId} and m.status = 'draft'
          and m.date between ${start}::date and ${end}::date) as draft_manual`);
  const row = r.rows[0];
  return { bank: row?.bank ?? 0, drafts: row?.drafts ?? 0, draftSales: row?.draft_sales ?? 0, draftManual: row?.draft_manual ?? 0 };
}

const hasBlockers = (b: ClosingBlockers) =>
  b.unprocessedBankTransactions > 0 || b.draftPurchaseDocuments > 0 || b.previousQuarterOpen !== null || b.notEnded || b.beforeBookkeepingStart || b.vatAccountsMismatch;

function blockerMessage(b: ClosingBlockers): string {
  const parts: string[] = [];
  if (b.notEnded) parts.push('het kwartaal is nog niet voorbij');
  if (b.beforeBookkeepingStart) parts.push('het kwartaal ligt voor de startdatum van de boekhouding');
  if (b.previousQuarterOpen) parts.push(`sluit eerst Q${b.previousQuarterOpen.quarter} ${b.previousQuarterOpen.year} af`);
  if (b.unprocessedBankTransactions > 0) parts.push(`${b.unprocessedBankTransactions} onverwerkte banktransactie(s) in het kwartaal (ook van gearchiveerde rekeningen)`);
  if (b.draftPurchaseDocuments > 0) parts.push(`${b.draftPurchaseDocuments} conceptbon(nen) in het kwartaal of zonder datum`);
  if (b.vatAccountsMismatch) parts.push('op Te betalen of Te vorderen btw staan boekingen zonder btw-rubriek; boek die tegen in hetzelfde kwartaal');
  return `Dit kwartaal kan nog niet worden afgesloten: ${parts.join('; ')}.`;
}

async function closedView(tx: Tx, ctx: Ctx, r: VatReturnRow): Promise<VatQuarter> {
  const q = quarterOf(r.periodStart);
  const [entry] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.vatReturnId, r.id), isNull(journalEntries.reversesEntryId)));
  const { roundingCents, parts, vatReturn } = storedReturn(r);
  const [open] = await loadOpenCorrections(tx, ctx.administrationId, { periodStart: r.periodStart });
  return {
    year: q.year,
    quarter: q.quarter,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    vatReturnId: r.id,
    closed: true,
    vatReturn,
    payableCents: r.payableCents,
    roundingCents,
    journalEntryId: entry?.id ?? null,
    filedOn: r.filedOn,
    closedAt: r.createdAt.toISOString(),
    blockers: null,
    canClose: false,
    bookkeepingStart: await bookkeepingStart(tx, ctx),
    parts: parts ?? null,
    waitingCorrections: [],
    includedCorrections: await loadDeclaredCorrections(tx, ctx.administrationId, r.id),
    openCorrections: open?.group ?? null,
    ...(await loadSupplementState(tx, ctx, r, open)),
  };
}

// ===== Read =====

export const vatQuarterInput = z
  .object({
    year,
    quarter: z.number().int().min(1).max(4),
    /** For an open quarter: shows the return with this choice, as closing with it would file it. */
    corrections: correctionChoicesInput.optional(),
  })
  .strict();

/**
 * A VAT quarter: closed (the filed return, the corrections in it, those still open on it and its supplements) or open (what closing
 * would file, what blocks it and which corrections on earlier quarters wait). For the closing screen.
 */
export async function getVatQuarter(ctx: Ctx, input: z.input<typeof vatQuarterInput>): Promise<VatQuarter> {
  const q = parseInput(vatQuarterInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'NL', ONLY);
    await requireVatReturns(tx, ctx.administrationId);
    const { start, end } = quarterRange(q.year, q.quarter);
    const closed = await findRegularReturn(tx, ctx.administrationId, start);
    if (closed) return closedView(tx, ctx, closed);
    const c = await computeQuarter(tx, ctx, q.year, q.quarter, q.corrections);
    const fullyLocked = await isLocked(tx, ctx, end, ['full']);
    return {
      year: q.year,
      quarter: q.quarter,
      periodStart: start,
      periodEnd: end,
      vatReturnId: null,
      closed: fullyLocked,
      vatReturn: c.closing?.vatReturn ?? null,
      payableCents: c.closing?.payableCents ?? null,
      roundingCents: c.closing?.roundingCents ?? null,
      journalEntryId: null,
      filedOn: null,
      closedAt: null,
      blockers: c.blockers,
      canClose: !fullyLocked && !hasBlockers(c.blockers),
      bookkeepingStart: await bookkeepingStart(tx, ctx),
      parts: c.closing?.parts ?? null,
      waitingCorrections: c.waiting.map(({ group }) => ({ ...group, choiceNeeded: group.verdict === 'may_join' })),
      includedCorrections: [],
      openCorrections: null,
      supplement: null,
      supplements: [],
      rubric3b: null,
    };
  });
}

/** The closed VAT quarters, newest first (a return whose quarter was reopened no longer counts). */
export async function listVatReturns(ctx: Ctx): Promise<{ items: VatQuarter[] }> {
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'NL', ONLY);
    const rows = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.kind, 'return'), isNull(vatReturns.reopenedAt))).orderBy(desc(vatReturns.periodStart));
    const items: VatQuarter[] = [];
    for (const r of rows) items.push(await closedView(tx, ctx, r));
    return { items };
  });
}

/** The closed fiscal years, newest first (without closings that were reopened). */
export async function listFiscalYearClosings(ctx: Ctx): Promise<{ items: FiscalYearClosing[] }> {
  return read(ctx, async (tx) => {
    const rows = await tx
      .select({ c: fiscalYearClosings, entryId: journalEntries.id })
      .from(fiscalYearClosings)
      .leftJoin(journalEntries, and(eq(journalEntries.administrationId, fiscalYearClosings.administrationId), eq(journalEntries.fiscalYearClosingId, fiscalYearClosings.id), isNull(journalEntries.reversesEntryId)))
      .where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), isNull(fiscalYearClosings.reopenedAt)))
      .orderBy(desc(fiscalYearClosings.year));
    const items = [];
    for (const r of rows) items.push(await yearView(tx, ctx, r.c, r.entryId));
    return { items };
  });
}

async function yearView(tx: Tx, ctx: Ctx, c: typeof fiscalYearClosings.$inferSelect, entryId: string | null): Promise<FiscalYearClosing> {
  // Result and private amounts from the closing entry itself: what went to the account with the role equity. The Belgian
  // classes 69 and 79 are no part of the result, as in the profit and loss account (BE58).
  const r = await tx.execute<{ result: string; priv: string }>(sql`
    select coalesce(sum(case when a.type in ('revenue', 'expense') and not (d.bookkeeping_country = 'BE' and a.code ~ '^[67]9') then l.amount_cents end), 0)::text as result,
           coalesce(sum(case when a.type = 'equity' and a.closes_at_year_end then -l.amount_cents end), 0)::text as priv
      from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      join administrations d on d.id = l.administration_id
     where l.administration_id = ${ctx.administrationId} and l.entry_id = ${entryId ?? '00000000-0000-0000-0000-000000000000'}::uuid`);
  const norm = (s: string | undefined) => {
    const n = Number(s ?? 0);
    return n === 0 ? 0 : n;
  };
  const priorYearsResultCents = await openingResult(tx, ctx, c.year);
  const distribution = await loadDistribution(tx, ctx.administrationId, c.id);
  return { id: c.id, year: c.year, resultCents: norm(r.rows[0]?.result) - priorYearsResultCents, priorYearsResultCents, privateCents: norm(r.rows[0]?.priv), journalEntryId: entryId, closedAt: c.closedAt.toISOString(), ...(distribution.length > 0 ? { distribution } : {}) };
}

/** Result of earlier years in an opening balance on 1 January of the year (B79), as in the reports. */
async function openingResult(tx: Tx, ctx: Ctx, y: number): Promise<number> {
  const r = await tx.execute<{ result: string }>(sql`
    select coalesce(-sum(l.amount_cents), 0)::text as result
      from journal_entries e
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where e.administration_id = ${ctx.administrationId} and e.source_type = 'opening_balance' and e.date = ${`${y}-01-01`}::date
       and a.type in ('revenue', 'expense')`);
  return Number(r.rows[0]?.result ?? 0);
}

// ===== Close a VAT quarter =====

export const closeVatQuarterInput = z
  .object({
    year,
    quarter: z.number().int().min(1).max(4),
    /** The date the return was filed with the Belastingdienst, if already known. */
    filedOn: z.iso.date().nullable().optional(),
    /** Per earlier quarter with corrections of up to EUR 1.000 net: whether they go along in this return (B251). */
    corrections: correctionChoicesInput.optional(),
    idempotencyKey,
  })
  .strict();

/**
 * Closes a VAT quarter (B9, B32): stores the return (exact and rounded per rubric), books the closing
 * entry (Te betalen and Te vorderen btw to Btw-afdracht, rounding to 4930) and sets the VAT lock, in
 * one transaction. Refused while the quarter has unprocessed bank transactions (also of archived bank
 * accounts) or draft purchase documents, while the previous quarter is open, and before the quarter
 * has ended. Also refused while a choice in `corrections` is missing, with the quarters as
 * `{ correctionChoices: [{ year, quarter }] }` in the details. The corrections that go along are linked to the return.
 */
export async function closeVatQuarter(ctx: Ctx, input: z.input<typeof closeVatQuarterInput>): Promise<VatQuarter> {
  const { idempotencyKey: key, ...data } = parseInput(closeVatQuarterInput, input);
  return mutate(ctx, { action: 'vat_quarter.close', entityType: 'vat_return', input: data, idempotencyKey: key, stillHolds: vatReturnCounts }, async (tx) => {
    await requireCountry(tx, ctx, 'NL', ONLY);
    // First, before any booking or row lock: no booking of this administration runs until commit.
    await lockPeriods(tx);
    await requireVatReturns(tx, ctx.administrationId);
    const { start, end } = quarterRange(data.year, data.quarter);
    const existing = await findRegularReturn(tx, ctx.administrationId, start);
    if (existing || (await isLocked(tx, ctx, start, ['vat', 'full'])) || (await isLocked(tx, ctx, end, ['vat', 'full']))) {
      throw new ServiceError('conflict', `Q${data.quarter} ${data.year} is al afgesloten.`);
    }
    if (data.filedOn) assertFilingDate(data.filedOn, end, 'return');
    const c = await computeQuarter(tx, ctx, data.year, data.quarter, data.corrections);
    if (hasBlockers(c.blockers) || !c.closing) throw new ServiceError('validation', blockerMessage(c.blockers), c.blockers);
    const { undecided, along } = c.chosen;
    if (undecided.length > 0) {
      throw new ServiceError('validation', `Kies eerst of de correcties op ${undecided.map(quarterLabel).join(' en ')} meegaan in deze aangifte.`, { correctionChoices: undecided });
    }
    const closing = c.closing;
    const [ret] = await tx
      .insert(vatReturns)
      .values({
        administrationId: ctx.administrationId,
        periodStart: start,
        periodEnd: end,
        rubrics: { ...closing.vatReturn, roundingCents: closing.roundingCents, parts: closing.parts },
        payableCents: closing.payableCents,
        filedOn: data.filedOn ?? null,
        closedByUserId: ctx.userId,
        createdVia: ctx.source,
      })
      .returning();
    if (!ret) throw new Error('vat return insert returned nothing');
    await declareCorrections(tx, ctx.administrationId, ret.id, along.map((a) => a.group));
    let entry: { id: string; entryNo: number } | null = null;
    if (closing.lines.length > 0) {
      entry = await insertJournalEntry(tx, ctx.administrationId, {
        date: end,
        vatDate: end,
        description: `Btw-afsluiting Q${data.quarter} ${data.year}`,
        sourceType: 'vat_return',
        vatReturnId: ret.id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: closing.lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description ?? null })),
      });
    }
    await tx.insert(periodLocks).values({ administrationId: ctx.administrationId, kind: 'vat', startDate: start, endDate: end, vatReturnId: ret.id, closedByUserId: ctx.userId });
    return {
      result: await closedView(tx, ctx, ret),
      entityId: ret.id,
      summary: { period: `${data.year}-Q${data.quarter}`, payableCents: closing.payableCents, roundingCents: closing.roundingCents, entryNo: entry?.entryNo ?? null, ...(along.length > 0 ? { corrections: along.map(({ group: g }) => ({ period: `${g.year}-Q${g.quarter}`, entries: g.entries.length, netVatCents: g.netVatCents })) } : {}) },
    };
  });
}

// ===== Close a fiscal year =====

export const closeFiscalYearInput = z
  .object({
    year,
    /** The result per partner, exactly the result together: required in a vof or maatschap, refused elsewhere. */
    distribution: z.array(z.object({ partnerId: z.uuid(), amountCents: z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) }).strict()).max(MAX_PARTNERS).optional(),
    idempotencyKey,
  })
  .strict();

/**
 * Closes a fiscal year (PLAN.md 5.6, B32): the closing entry per 31-12 brings revenue, expenses and
 * every equity account that closes at year end to the account with the role equity, then a full lock. Requires the VAT locks of every quarter of
 * the year (from the quarter of the bookkeeping start date) and a closed previous year. A Belgian
 * administration needs its own VAT periods closed; a Belgian company keeps its equity accounts (BE7). In a vof or maatschap the
 * result and the private accounts go to the capital of each partner instead, in the given division (B141).
 */
export async function closeFiscalYear(ctx: Ctx, input: z.input<typeof closeFiscalYearInput>): Promise<FiscalYearClosing> {
  const { idempotencyKey: key, ...data } = parseInput(closeFiscalYearInput, input);
  return mutate(ctx, { action: 'fiscal_year.close', entityType: 'fiscal_year_closing', input: data, idempotencyKey: key, stillHolds: yearClosingCounts }, async (tx) => {
    await lockPeriods(tx);
    const first = `${data.year}-01-01`;
    const last = `${data.year}-12-31`;
    const [existing] = await tx.select({ id: fiscalYearClosings.id }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), eq(fiscalYearClosings.year, data.year), isNull(fiscalYearClosings.reopenedAt)));
    if (existing || (await isLocked(tx, ctx, last, ['full'])) || (await isLocked(tx, ctx, first, ['full']))) throw new ServiceError('conflict', `Boekjaar ${data.year} is al afgesloten.`);
    if (last >= today()) throw new ServiceError('validation', `Boekjaar ${data.year} is nog niet voorbij.`);
    const start = await bookkeepingStart(tx, ctx);
    // Without a start (nothing booked, no setting) an empty year can be closed, like its quarters.
    if (start !== null && last < start) throw new ServiceError('validation', `Boekjaar ${data.year} ligt voor de start van de boekhouding.`);
    // Nothing may be left that can only be booked in this year (B40): after the full lock it never could.
    const counts = await periodCounts(tx, ctx, first, last);
    const blocking: string[] = [];
    if (counts.bank > 0) blocking.push(`${counts.bank} onverwerkte banktransactie(s) in het jaar (ook van gearchiveerde rekeningen)`);
    if (counts.drafts > 0) blocking.push(`${counts.drafts} conceptbon(nen) in het jaar of zonder datum`);
    if (blocking.length > 0) throw new ServiceError('validation', `Boekjaar ${data.year} kan nog niet worden afgesloten: ${blocking.join('; ')}.`, counts);
    // The previous year must be closed (full lock), unless it lies entirely before the start (B40).
    const prevEnd = shiftDate(first, -1);
    if (start !== null && prevEnd >= start && !(await isLocked(tx, ctx, prevEnd, ['full']))) throw new ServiceError('validation', `Sluit eerst boekjaar ${data.year - 1} af.`);

    const country = await countryOf(tx, ctx.administrationId);
    // Without VAT returns there are no quarters to close first (B82).
    const open: string[] = [];
    if (country === 'BE') {
      for (const p of vatPeriodsToClose(await loadVatPeriods(tx, ctx, data.year), start)) {
        if (!(await isCovered(tx, ctx, p.start, p.end, start))) open.push(vatPeriodName(p));
      }
      if (open.length > 0) throw new ServiceError('validation', `Sluit eerst de btw-perioden af: ${open.join(', ')} ${data.year}.`, { openPeriods: open });
    }
    const quarters = country === 'BE' || (await loadVatPeriod(tx, ctx.administrationId)) === 'none' ? [] : quartersToClose(data.year, start);
    for (const q of quarters) {
      if (!(await isCovered(tx, ctx, q.start, q.end, start))) open.push(`Q${q.quarter}`);
    }
    if (open.length > 0) throw new ServiceError('validation', `Sluit eerst de btw-kwartalen af: ${open.join(', ')} ${data.year}.`, { openQuarters: open });

    const balancesOn = async (date: string) => {
      const r = await tx.execute<{ id: string; code: string; type: string; system_role: string | null; closes: boolean; partner_id: string | null; balance: string }>(sql`
        select a.id, a.code, a.type, a.system_role, a.closes_at_year_end as closes, a.partner_id, sum(l.amount_cents)::text as balance
          from journal_entries e
          join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
          join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
         where e.administration_id = ${ctx.administrationId} and e.date <= ${date}::date
         group by a.id, a.type, a.system_role, a.closes_at_year_end, a.partner_id, a.code
         order by a.code`);
      return r.rows.map((b) => ({ accountId: b.id, code: b.code, type: b.type, systemRole: b.system_role, closesAtYearEnd: b.closes, partnerId: b.partner_id, balanceCents: Number(b.balance) }));
    };
    const { words, hasPartners } = await loadProfile(tx, ctx.administrationId);
    const equity = await systemAccount(tx, ctx, 'equity', words.equity);
    if (!hasPartners && data.distribution) throw new ServiceError('validation', 'Het resultaat verdelen kan alleen bij een vof of maatschap.');
    const balances = await balancesOn(last);
    const partners = hasPartners ? await loadPartners(tx, ctx.administrationId) : [];
    const closing = hasPartners
      ? closePartnership(balances, partners, await loadPartnerAccounts(tx, ctx.administrationId), data.distribution)
      : buildYearClosing({ balances, equityAccountId: equity, closingLine: words.closingLine });
    const priorYearsResultCents = await openingResult(tx, ctx, data.year);
    const appropriated = country === 'BE' ? balances.filter((b) => (b.type === 'revenue' || b.type === 'expense') && isAppropriation(b.code)).reduce((n, b) => n + b.balanceCents, 0) : 0;
    const resultCents = closing.resultCents + appropriated - priorYearsResultCents;

    // Before this closing exists: a year that was reopened keeps the percentages it had.
    const shares = await loadYearShares(tx, ctx.administrationId, data.year, partners);
    const [row] = await tx.insert(fiscalYearClosings).values({ administrationId: ctx.administrationId, year: data.year, closedByUserId: ctx.userId, createdVia: ctx.source }).returning();
    if (!row) throw new Error('fiscal year closing insert returned nothing');
    const distribution = partners.map((p) => ({ partnerId: p.id, name: p.name, amountCents: data.distribution!.find((d) => d.partnerId === p.id)!.amountCents, profitSharePpm: shares.get(p.id)! }));
    if (hasPartners) {
      await tx.insert(profitDistributions).values(distribution.map(({ name: _name, ...d }) => ({ administrationId: ctx.administrationId, fiscalYearClosingId: row.id, ...d })));
    }
    let entry: { id: string; entryNo: number } | null = null;
    if (closing.lines.length > 0) {
      entry = await insertJournalEntry(tx, ctx.administrationId, {
        date: last,
        vatDate: last,
        description: `Afsluiting boekjaar ${data.year}`,
        sourceType: 'year_close',
        fiscalYearClosingId: row.id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: closing.lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description ?? null })),
      });
    }
    await tx.insert(periodLocks).values({ administrationId: ctx.administrationId, kind: 'full', startDate: first, endDate: last, closedByUserId: ctx.userId });
    return {
      result: { id: row.id, year: row.year, resultCents, priorYearsResultCents, privateCents: closing.privateCents, journalEntryId: entry?.id ?? null, closedAt: row.closedAt.toISOString(), ...(hasPartners ? { distribution } : {}) },
      entityId: row.id,
      summary: { year: data.year, resultCents, priorYearsResultCents, privateCents: closing.privateCents, entryNo: entry?.entryNo ?? null, ...(hasPartners ? { distribution: data.distribution } : {}) },
    };
  });
}

function closePartnership(balances: PartnerBalance[], partners: Partner[], accounts: PartnerAccountRef[], distribution: PartnerAmount[] | undefined) {
  if (!distribution) throw new ServiceError('validation', 'Verdeel eerst het resultaat: geef van elke vennoot het aandeel op.');
  if (distribution.some((d) => !partners.some((p) => p.id === d.partnerId))) throw notFound('Vennoot');
  const capitalAccounts = new Map(partners.map((p) => [p.id, accounts.find((a) => a.partnerId === p.id && a.role === 'capital')!.accountId]));
  try {
    return buildPartnershipClosing({ balances, capitalAccounts, distribution });
  } catch (e) {
    if (e instanceof DistributionError) throw new ServiceError('validation', e.message);
    throw e;
  }
}

/** The period locks that count, oldest first (for the closing screen). */
export async function listPeriodLocks(ctx: Ctx): Promise<{ items: { kind: string; startDate: string; endDate: string; vatReturnId: string | null; closedAt: string }[] }> {
  return read(ctx, async (tx) => {
    const rows = await tx.select().from(periodLocks).where(and(eq(periodLocks.administrationId, ctx.administrationId), isNull(periodLocks.releasedAt))).orderBy(asc(periodLocks.startDate), asc(periodLocks.kind));
    return { items: rows.map((r) => ({ kind: r.kind, startDate: r.startDate, endDate: r.endDate, vatReturnId: r.vatReturnId, closedAt: r.closedAt.toISOString() })) };
  });
}

// ===== Filing date =====

export const setVatReturnFiledOnInput = z.object({ vatReturnId: z.uuid(), filedOn: z.iso.date(), idempotencyKey }).strict();

/**
 * Records the date the return of a closed quarter, or a supplement over it, was filed (closing usually comes first).
 * Set once, after the end of the quarter and not in the future; the database refuses a second change and any other change (0008). Gives the
 * quarter back, for a supplement too: its date is in `supplements`.
 */
export async function setVatReturnFiledOn(ctx: Ctx, input: z.input<typeof setVatReturnFiledOnInput>): Promise<VatQuarter> {
  const { idempotencyKey: key, ...data } = parseInput(setVatReturnFiledOnInput, input);
  return mutate(ctx, { action: 'vat_return.set_filed_on', entityType: 'vat_return', input: data, idempotencyKey: key }, async (tx) => {
    await requireCountry(tx, ctx, 'NL', ONLY);
    const [r] = await tx.select().from(vatReturns).where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.id, data.vatReturnId), isNull(vatReturns.reopenedAt))).for('update');
    if (!r) throw new ServiceError('not_found', 'Btw-aangifte niet gevonden.');
    const what = r.kind === 'supplement' ? 'suppletie' : 'aangifte';
    if (r.filedOn) throw new ServiceError('conflict', `De indieningsdatum van deze ${what} staat al op ${r.filedOn}.`);
    assertFilingDate(data.filedOn, r.periodEnd, r.kind);
    const [updated] = await tx
      .update(vatReturns)
      .set({ filedOn: data.filedOn })
      .where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.id, r.id)))
      .returning();
    const ofQuarter = r.kind === 'supplement' ? await findRegularReturn(tx, ctx.administrationId, r.periodStart) : updated;
    return { result: await closedView(tx, ctx, ofQuarter!), entityId: r.id, summary: { filedOn: data.filedOn, ...(r.kind === 'supplement' ? { supplementNo: r.supplementNo } : {}) } };
  });
}
