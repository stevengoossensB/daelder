import { and, asc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { sumCents } from '@/core/money';
import { today } from '@/core/today';
import { type Period } from '@/core/reports';
import { type VatClosingLineInput, buildVatSupplement, quarterOf, quarterRange, roundEuro } from '@/core/vat-closing';
import { correctionTerm, interestFreeThrough, rubric3bOfQuarter } from '@/core/vat-correction';
import { insertJournalEntry } from '@/db/journal-store';
import { journalEntries, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from './context';
import { mutate, parseInput } from './run';
import {
  type CorrectionGroup,
  type LoadedCorrections,
  type OpenCorrectionGroup,
  type QuarterRef,
  type VatLineRow,
  correctionGroupSchema,
  correctionTermFields,
  declareCorrections,
  dueDateOf,
  loadDeclaredCorrections,
  loadOpenCorrections,
  quarterInput,
  quarterLabel,
  quarterSchema,
  toClosingLine,
} from './vat-corrections';
import { requireVatReturns } from './vat-period';
import { type VatReturnRow, findRegularReturn, loadVatAccounts, lockPeriods, storedReturn, vatReturnCounts, vatReturnRubricsSchema } from './vat-return';

/**
 * The supplementary VAT return over a closed quarter (docs/voorstel-suppletie.md point 4, B252, B253): what goes on
 * the form, and closing it. Closing is not available via MCP. Reopening is in reopen.ts.
 */

// ===== What the screens and get_vat_quarter show =====

/** What the form needs, and what to know when filing it: for a supplement that is not closed yet and for a closed one. */
export const supplementFiguresSchema = z.object({
  vatReturn: vatReturnRubricsSchema.describe('Alle rubrieken zoals ze hadden moeten zijn, exact en afgerond op hele euro\'s (B9), met 5a, 5b en het eindtotaal. Dit vul je in, niet de verschillen.'),
  priorPayableCents: z.number().int().describe('"Totaalbedrag eerdere btw-aangifte over dit tijdvak": de aangifte plus de eerdere suppleties.'),
  payableCents: z.number().int().describe('Het afgeronde eindtotaal min priorPayableCents. Positief: te betalen, na de naheffingsaanslag. Negatief: terug te krijgen.'),
  roundingCents: z.number().int().describe('Wat op Afrondingsverschillen btw-aangifte komt: negatief is een voordeel, positief een nadeel. Altijd minder dan EUR 8.'),
  dueDate: z.string().describe('Uiterste dag om de suppletie in te dienen: acht weken na de dag waarop de eerste correctie is geboekt, of eerder als de fout eerder is gezien.'),
  ...correctionTermFields,
  interestFreeThrough: z.string().describe('Tot en met deze dag ingediend kost de suppletie geen belastingrente.'),
  rubric3bChanges: z.boolean().describe('Of rubriek 3b anders is dan op de vorige aangifte of suppletie over dit kwartaal. Dan is ook een brief aan het Central Liaison Office nodig.'),
  filedBefore: z
    .object({
      supplementNo: z.number().int(),
      filedOn: z.string(),
      byObjection: z.boolean().describe('True: die suppletie leverde een bedrag op, dus een wijziging gaat met een bezwaar tegen de naheffingsaanslag of teruggaafbeschikking, binnen zes weken. False: ze leverde niets op, dan dien je een nieuwe suppletie in.'),
    })
    .nullable()
    .describe('De laatste eerdere suppletie over dit kwartaal die al is ingediend.'),
});
export type SupplementFigures = z.infer<typeof supplementFiguresSchema>;

/** A supplement that is not closed yet. */
export const openSupplementSchema = supplementFiguresSchema.extend({
  blockedBy: z
    .object({ kind: z.enum(['return', 'supplement']), supplementNo: z.number().int().nullable(), vatReturnId: z.uuid() })
    .nullable()
    .describe('De vorige aangifte of suppletie over dit kwartaal, als die nog geen indieningsdatum heeft: de suppletie kan pas daarna worden afgesloten. Null als niets het tegenhoudt.'),
});
type OpenSupplement = z.infer<typeof openSupplementSchema>;

export const vatSupplementSchema = supplementFiguresSchema.extend({
  vatReturnId: z.uuid(),
  supplementNo: z.number().int().describe('Volgnummer binnen het kwartaal. Heropende suppleties houden hun nummer, dus er kan een nummer ontbreken.'),
  periodStart: z.string(),
  periodEnd: z.string(),
  closedAt: z.string(),
  filedOn: z.string().nullable(),
  journalEntryId: z.uuid().nullable().describe('De afsluitboeking; null als er geen btw te boeken was.'),
  corrections: correctionGroupSchema.describe('De correcties die in deze suppletie zijn verwerkt.'),
});
export type VatSupplement = z.infer<typeof vatSupplementSchema>;

const rubric3bAmount = z.object({ exactCents: z.number().int(), roundedCents: z.number().int() });
export const rubric3bSchema = z.object({
  filed: rubric3bAmount.describe('3b van de aangifte, zonder suppleties.'),
  correct: rubric3bAmount.describe('3b zoals het moet zijn: de aangifte plus elke 3b-correctie op dit kwartaal, ook die elders al als verwerkt telt. Gelijk aan 3b op een suppletie die nu wordt gemaakt.'),
});

export interface SupplementState {
  supplement: OpenSupplement | null;
  supplements: VatSupplement[];
  rubric3b: z.infer<typeof rubric3bSchema> | null;
}

// ===== Reading =====

/** The supplements over the quarter of this return that count, in the order of closing. */
async function loadSupplementRows(tx: Tx, ret: VatReturnRow): Promise<VatReturnRow[]> {
  return tx
    .select()
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, ret.administrationId), eq(vatReturns.kind, 'supplement'), eq(vatReturns.periodStart, ret.periodStart), isNull(vatReturns.reopenedAt)))
    .orderBy(asc(vatReturns.supplementNo));
}

/** The 3b lines of every correction that changes 3b of the quarter, open or declared anywhere (B253). */
async function load3bLines(tx: Tx, ret: VatReturnRow): Promise<VatClosingLineInput[]> {
  const { rows } = await tx.execute<VatLineRow>(sql`
    select l.amount_cents::text, l.vat_rubric, l.vat_component, a.system_role
      from vat_corrections c
      join journal_lines l on l.administration_id = c.administration_id and l.entry_id = c.entry_id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where c.administration_id = ${ret.administrationId}::uuid and c.rubric_3b_period_start = ${ret.periodStart}::date and l.vat_rubric = '3b'`);
  return rows.map(toClosingLine);
}

const rounded3b = (r: Pick<SupplementFigures, 'vatReturn'>) => r.vatReturn.rubrics['3b'].rounded.baseCents;

/** The figures with what follows from the return and the supplements before it: `forms`, oldest first. `what`: see `correctionTerm`. */
function withContext(
  forms: readonly VatReturnRow[],
  corrections: CorrectionGroup,
  figures: Pick<SupplementFigures, 'vatReturn' | 'priorPayableCents' | 'payableCents' | 'roundingCents'>,
  what: 'open' | 'closed_supplement' | 'nothing',
): SupplementFigures {
  const filed = forms.filter((f) => f.kind === 'supplement' && f.filedOn).at(-1);
  return {
    ...figures,
    dueDate: dueDateOf(corrections),
    ...correctionTerm(corrections.periodEnd, today(), what),
    interestFreeThrough: interestFreeThrough(corrections.periodEnd),
    rubric3bChanges: rounded3b(figures) !== rounded3b(storedReturn(forms.at(-1)!)),
    filedBefore: filed ? { supplementNo: filed.supplementNo!, filedOn: filed.filedOn!, byObjection: filed.payableCents !== 0 } : null,
  };
}

async function closedSupplement(tx: Tx, row: VatReturnRow, before: readonly VatReturnRow[]): Promise<VatSupplement> {
  const [entry] = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, row.administrationId), eq(journalEntries.vatReturnId, row.id), isNull(journalEntries.reversesEntryId)));
  const [corrections] = await loadDeclaredCorrections(tx, row.administrationId, row.id);
  if (!corrections) throw new Error('a supplement always has corrections');
  const { vatReturn, roundingCents } = storedReturn(row);
  return {
    ...withContext(before, corrections, { vatReturn, priorPayableCents: row.priorPayableCents!, payableCents: row.payableCents, roundingCents }, row.filedOn ? 'nothing' : 'closed_supplement'),
    vatReturnId: row.id,
    supplementNo: row.supplementNo!,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    closedAt: row.createdAt.toISOString(),
    filedOn: row.filedOn,
    journalEntryId: entry?.id ?? null,
    corrections,
  };
}

/** A supplement states what was declared before, so the last of `forms` must have been filed (B252). */
function blockedBy(forms: readonly VatReturnRow[]): OpenSupplement['blockedBy'] {
  const last = forms.at(-1)!;
  return last.filedOn ? null : { kind: last.kind === 'supplement' ? 'supplement' : 'return', supplementNo: last.supplementNo, vatReturnId: last.id };
}

/** Everything about supplements over the quarter of this return. `open`: the corrections that are open on it. */
export async function loadSupplementState(tx: Tx, ctx: Ctx, ret: VatReturnRow, open: LoadedCorrections<OpenCorrectionGroup> | undefined): Promise<SupplementState> {
  const rows = await loadSupplementRows(tx, ret);
  const forms = [ret, ...rows];
  const lines3b = await load3bLines(tx, ret);
  const supplements: VatSupplement[] = [];
  for (const [i, row] of rows.entries()) supplements.push(await closedSupplement(tx, row, forms.slice(0, i + 1)));
  const amount3b = (exactCents: number) => ({ exactCents, roundedCents: roundEuro(exactCents, 'down') });
  const filed3b = storedReturn(ret).vatReturn.rubrics['3b'].exact.baseCents;
  return {
    supplement: open && open.group.verdict !== 'nothing_to_declare' ? { ...(await compute(tx, ctx, forms, lines3b, open)).figures, blockedBy: blockedBy(forms) } : null,
    supplements,
    rubric3b: lines3b.length > 0 ? { filed: amount3b(filed3b), correct: amount3b(rubric3bOfQuarter(filed3b, lines3b)) } : null,
  };
}

/** What a supplement would hold now: on top of the last of `forms`, which starts with the return, with all open corrections (B252). */
async function compute(tx: Tx, ctx: Ctx, forms: readonly VatReturnRow[], lines3b: readonly VatClosingLineInput[], open: LoadedCorrections<OpenCorrectionGroup>) {
  const { lines, ...figures } = buildVatSupplement({
    base: storedReturn(forms.at(-1)!).vatReturn.rubrics,
    priorPayableCents: sumCents(forms.map((f) => f.payableCents)),
    corrections: open.lines,
    rubric3bCents: rubric3bOfQuarter(storedReturn(forms[0]!).vatReturn.rubrics['3b'].exact.baseCents, lines3b),
    accounts: await loadVatAccounts(tx, ctx),
  });
  return { figures: withContext(forms, open.group, figures, 'open'), lines };
}

// ===== In the reports (B256) =====

/** A supplement on one line. */
export const supplementLineSchema = z.object({
  vatReturnId: z.uuid(),
  ...quarterSchema.shape,
  supplementNo: vatSupplementSchema.shape.supplementNo,
  payableCents: z.number().int().describe('Het verschil met wat eerder is aangegeven, in hele euro\'s. Positief: te betalen. Negatief: terug te krijgen.'),
  closedAt: z.string(),
  filedOn: z.string().nullable().describe('De indieningsdatum; null als die nog niet is ingevuld.'),
});
export type SupplementLine = z.infer<typeof supplementLineSchema>;

/** The supplements that count over the quarters that overlap the period, in order. */
export async function loadSupplementLines(tx: Tx, administrationId: string, period: Period): Promise<SupplementLine[]> {
  const rows = await tx
    .select()
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, administrationId), eq(vatReturns.kind, 'supplement'), isNull(vatReturns.reopenedAt), lte(vatReturns.periodStart, period.to), gte(vatReturns.periodEnd, period.from)))
    .orderBy(asc(vatReturns.periodStart), asc(vatReturns.supplementNo));
  return rows.map((r) => {
    const { year, quarter } = quarterOf(r.periodStart);
    return { vatReturnId: r.id, year, quarter, supplementNo: r.supplementNo!, payableCents: r.payableCents, closedAt: r.createdAt.toISOString(), filedOn: r.filedOn };
  });
}

// ===== Closing =====

export const closeVatSupplementInput = quarterInput.extend({ idempotencyKey: z.string().min(1).max(200).optional() }).strict();

/** Why there is nothing for a supplement in corrections that change no amount of a return. */
function nothingToDeclare(group: OpenCorrectionGroup): string {
  const q = quarterLabel(group);
  const processed = `De correcties tellen als verwerkt zodra je ${quarterLabel(group.joinsQuarter!)} afsluit.`;
  return group.rubrics.length > 0
    ? `De correcties op ${q} veranderen alleen rubriek 3b. Daarvoor is geen suppletie nodig: stuur alleen een brief aan het Central Liaison Office. ${processed}`
    : `De correcties op ${q} heffen elkaar op, dus een suppletie is niet nodig. ${processed}`;
}

function notFiled(blocked: NonNullable<OpenSupplement['blockedBy']>, quarter: QuarterRef): string {
  const q = quarterLabel(quarter);
  return blocked.kind === 'return'
    ? `Vul eerst de indieningsdatum van de aangifte over ${q} in. Een suppletie noemt wat je al hebt aangegeven, dus die aangifte moet zijn ingediend.`
    : `Vul eerst de indieningsdatum van suppletie ${blocked.supplementNo} over ${q} in. Een nieuwe suppletie noemt wat je al hebt aangegeven, dus die moet zijn ingediend. ` +
        `Is ze niet ingediend, dan kun je haar ook heropenen met het script (reopen --supplement ${quarter.year}-Q${quarter.quarter}): haar correcties gaan dan mee in de nieuwe.`;
}

/**
 * Closes a supplement over a closed quarter (B252): stores every rubric as it should have been with the difference,
 * links all corrections that are open on the quarter, and books the closing entry on today with its VAT date on the
 * last day of the quarter. Allowed under the limit of EUR 1.000 too. Refused when nothing is open, when the
 * corrections change no amount of a return, and while the form before it has no filing date, with that form as
 * `{ blockedBy: { kind, supplementNo, vatReturnId } }` in the details.
 */
export async function closeVatSupplement(ctx: Ctx, input: z.input<typeof closeVatSupplementInput>): Promise<VatSupplement> {
  const { idempotencyKey: key, ...data } = parseInput(closeVatSupplementInput, input);
  return mutate(ctx, { action: 'vat_supplement.close', entityType: 'vat_return', input: data, idempotencyKey: key, stillHolds: (tx, r) => vatReturnCounts(tx, ctx.administrationId, r) }, async (tx) => {
    // First, before any booking or row lock: no correction is booked between the figures and the commit.
    await lockPeriods(tx);
    await requireVatReturns(tx, ctx.administrationId);
    const { start, end } = quarterRange(data.year, data.quarter);
    const label = quarterLabel(data);
    const ret = await findRegularReturn(tx, ctx.administrationId, start);
    if (!ret) throw new ServiceError('validation', `Van ${label} is in Daelder geen btw-aangifte afgesloten, dus er is geen suppletie over te maken.`);
    const [open] = await loadOpenCorrections(tx, ctx.administrationId, { periodStart: start });
    if (!open) throw new ServiceError('validation', `Er staan geen correcties op ${label} open, dus er is niets voor een suppletie.`);
    if (open.group.verdict === 'nothing_to_declare') throw new ServiceError('validation', nothingToDeclare(open.group));

    const forms = [ret, ...(await loadSupplementRows(tx, ret))];
    const blocked = blockedBy(forms);
    if (blocked) throw new ServiceError('validation', notFiled(blocked, data), { blockedBy: blocked });
    const { figures, lines } = await compute(tx, ctx, forms, await load3bLines(tx, ret), open);
    const { vatReturn, priorPayableCents, payableCents, roundingCents } = figures;
    const [row] = await tx
      .insert(vatReturns)
      .values({
        administrationId: ctx.administrationId,
        kind: 'supplement',
        periodStart: start,
        periodEnd: end,
        rubrics: { ...vatReturn, roundingCents },
        priorPayableCents,
        payableCents,
        closedByUserId: ctx.userId,
        createdVia: ctx.source,
      })
      .returning();
    if (!row) throw new Error('supplement insert returned nothing');
    await declareCorrections(tx, ctx.administrationId, row.id, [open.group]);
    let entryNo: number | null = null;
    if (lines.length > 0) {
      const entry = await insertJournalEntry(tx, ctx.administrationId, {
        date: today(),
        vatDate: end,
        description: `Btw-suppletie ${label}`,
        sourceType: 'vat_return',
        vatReturnId: row.id,
        createdByUserId: ctx.userId,
        createdVia: ctx.source,
        lines: lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: l.description ?? null })),
      });
      entryNo = entry.entryNo;
    }
    return {
      result: await closedSupplement(tx, row, forms),
      entityId: row.id,
      summary: { period: `${data.year}-Q${data.quarter}`, supplementNo: row.supplementNo, priorPayableCents, payableCents, roundingCents, entryNo, corrections: open.group.entries.length },
    };
  });
}
