import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { sumCents } from '@/core/money';
import { type Period } from '@/core/reports';
import { auditfiles } from '@/core/quarter-state';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { RUBRICS, type Rubric, type VatComponent } from '@/core/vat';
import { type VatClosingLineInput, quarterOf, quarterRange, shiftDate } from '@/core/vat-closing';
import { type CorrectionVerdict, correctableThrough, correctionTerm, correctionVatDate, correctionVerdict, isCorrectable, joiningQuarter, openCorrectionsText, supplementDueDate } from '@/core/vat-correction';
import { type RubricLine, sumByRubric } from '@/core/vat-report';
import { type JournalSourceType } from '@/db/journal-store';
import { ledgerImports, vatCorrections, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { BEFORE_IMPORTED_PERIOD, type Ctx, IMPORTED_HISTORY, ServiceError, beforeImportDetails } from './context';
import { countryOf } from './country';
import { closedPeriods } from './direct-payments';

/**
 * Corrections on a VAT quarter whose return is closed (docs/voorstel-suppletie.md, B250-B254): where the VAT of a new
 * booking or a reversal goes, the row that says which quarter it corrects, and what is still open. Closing a quarter is
 * in closing.ts.
 */

// ===== Quarters =====

export type Quarter = ReturnType<typeof quarterOf>;

const quarterFields = { year: z.number().int().min(FIRST_ENTRY_YEAR).max(2999), quarter: z.number().int().min(1).max(4) };
/** A quarter in the input of a use-case. */
export const quarterInput = z.object(quarterFields).strict();
export const quarterSchema = z.object({ year: z.number().int(), quarter: z.number().int() });
export type QuarterRef = z.infer<typeof quarterSchema>;

export const quarterLabel = (q: QuarterRef): string => `Q${q.quarter} ${q.year}`;
export const quarterRef = ({ year, quarter }: QuarterRef): QuarterRef => ({ year, quarter });

/**
 * Only a Dutch administration corrects a closed return as such. In Belgium a correction is an ordinary booking in an
 * open period, whatever its size (docs/beslissingen-belgie.md BE16, BE116), so there no return counts as correctable.
 */
export const takesCorrections = async (tx: Tx, administrationId: string): Promise<boolean> => (await countryOf(tx, administrationId)) === 'NL';

/** The return of a quarter that counts: not a supplement, and not reopened. */
const regularReturns = (administrationId: string) => and(eq(vatReturns.administrationId, administrationId), eq(vatReturns.kind, 'return'), isNull(vatReturns.reopenedAt));

/** The quarter that starts after the last closed return; null while no return is closed. */
export async function firstQuarterWithoutReturn(tx: Tx, administrationId: string): Promise<Quarter | null> {
  if (!(await takesCorrections(tx, administrationId))) return null;
  const [last] = await tx.select({ end: sql<string | null>`max(${vatReturns.periodEnd})::text` }).from(vatReturns).where(regularReturns(administrationId));
  return last?.end ? quarterOf(shiftDate(last.end, 1)) : null;
}

async function hasReturn(tx: Tx, administrationId: string, quarter: Quarter): Promise<boolean> {
  if (!(await takesCorrections(tx, administrationId))) return false;
  const rows = await tx.select({ id: vatReturns.id }).from(vatReturns).where(and(regularReturns(administrationId), eq(vatReturns.periodStart, quarter.start)));
  return rows.length > 0;
}

function assertInTime(quarter: Quarter): void {
  if (!isCorrectable(quarter.end, today())) {
    throw new ServiceError('validation', termPassedText(quarter));
  }
}

/** Refuses a quarter that has no return closed in the app, or that ended too long ago (B250). */
export async function requireCorrectableQuarter(tx: Tx, administrationId: string, ref: QuarterRef): Promise<Quarter> {
  if (!(await takesCorrections(tx, administrationId))) {
    throw new ServiceError('validation', 'Een correctie op een afgesloten kwartaal bestaat alleen in een Nederlandse administratie. In België boek je de correctie in een open periode: dan komt ze in de aangifte van die periode.');
  }
  const quarter = { ...quarterRef(ref), ...quarterRange(ref.year, ref.quarter) };
  if (!(await hasReturn(tx, administrationId, quarter))) {
    throw new ServiceError('validation', `Van ${quarterLabel(quarter)} is in Daelder geen btw-aangifte afgesloten, dus een boeking kan dat kwartaal niet verbeteren.`);
  }
  assertInTime(quarter);
  return quarter;
}

// ===== Booking a correction =====

export interface VatPlacement {
  vatDate: string;
  /** The closed quarter this booking corrects; null for an ordinary booking. */
  corrects: Quarter | null;
  /** The quarter whose rubric 3b changes, when that is another one: only for the reversal of a correction (B253, B254). */
  rubric3bPeriodStart?: string;
}

type BookedLine = { vatRubric?: string | null };
const inReturn = (lines: readonly BookedLine[]) => lines.some((l) => !!l.vatRubric);

const alreadyClosed = (quarter: QuarterRef) => `De btw van ${quarterLabel(quarter)} is al afgesloten`;

/** The refusal that asks the user to confirm a correction: the same for every flow, with the quarter as details. */
function askConfirmation(quarter: QuarterRef, what: string): never {
  throw new ServiceError('validation', `${alreadyClosed(quarter)}. ${what} wordt een correctie op die aangifte. Bevestig dat om te boeken.`, { vatCorrection: quarterRef(quarter) });
}

/** The quarter of a refusal that asks to confirm a correction; null for any other error. */
export function unconfirmedCorrection(e: ServiceError): QuarterRef | null {
  const parsed = z.object({ vatCorrection: quarterSchema }).safeParse(e.details);
  return parsed.success ? parsed.data.vatCorrection : null;
}

async function onQuarter(tx: Tx, administrationId: string, quarter: Quarter, bookingDate: string): Promise<VatPlacement> {
  const first = await firstQuarterWithoutReturn(tx, administrationId);
  if (!first) throw new Error(`${quarterLabel(quarter)} has a return, so there is a quarter after it`);
  return { vatDate: correctionVatDate(bookingDate, first), corrects: quarter };
}

/** The quarter with a closed return that a new booking changes; null without VAT for a return, or without such a return. */
async function changedReturn(tx: Tx, ctx: Ctx, input: { vatDate: string; lines: readonly BookedLine[] }): Promise<Quarter | null> {
  const quarter = quarterOf(input.vatDate);
  return inReturn(input.lines) && (await hasReturn(tx, ctx.administrationId, quarter)) ? quarter : null;
}

/**
 * The refusal of a booking date in or before the period of an auditfile, where the database takes no entry (B259); null
 * for any other date. A quarter that was imported in part has a return here (B258), so without this a user would confirm
 * a correction that cannot be booked. `reversal`: before the period the database decides, as an entry that was already
 * there can be reversed.
 */
async function importRefusal(tx: Tx, ctx: Ctx, bookingDate: string, { reversal = false } = {}): Promise<ServiceError | null> {
  const imports = auditfiles({ imports: await tx.select({ from: ledgerImports.periodStart, to: ledgerImports.periodEnd, format: ledgerImports.format }).from(ledgerImports).where(eq(ledgerImports.administrationId, ctx.administrationId)) });
  if (imports.some((i) => i.from <= bookingDate && bookingDate <= i.to)) return new ServiceError('validation', IMPORTED_HISTORY);
  if (!reversal && imports.some((i) => bookingDate < i.from)) return new ServiceError('validation', BEFORE_IMPORTED_PERIOD, beforeImportDetails(BEFORE_IMPORTED_PERIOD));
  return null;
}

/** Whether a booking on `bookingDate` can still correct this quarter: in time, and in an open fiscal year that is not imported up to that day. */
const takesCorrection = async (tx: Tx, ctx: Ctx, quarter: Quarter, bookingDate: string): Promise<boolean> =>
  isCorrectable(quarter.end, today()) && !(await closedPeriods(tx, ctx)).isClosed(bookingDate, false) && (await importRefusal(tx, ctx, bookingDate)) === null;

/**
 * The quarter for which `placeVat` would ask a confirmation now, so that a draft can say it beforehand (B250). Null when
 * the booking is no correction, and when it would be refused altogether.
 */
export async function expectedCorrection(tx: Tx, ctx: Ctx, input: { vatDate: string; bookingDate: string; lines: readonly BookedLine[] }): Promise<QuarterRef | null> {
  const quarter = await changedReturn(tx, ctx, input);
  return quarter && (await takesCorrection(tx, ctx, quarter, input.bookingDate)) ? quarterRef(quarter) : null;
}

/**
 * Where the VAT of a new booking goes (B250). `vatDate` is the VAT date by the ordinary rules of the flow. When the
 * return of that quarter is closed in the app, the booking is a correction on it and takes a VAT date in the first
 * quarter without a return; the user has to confirm that with `vatCorrection`. The refusal without it has
 * `{ vatCorrection: { year, quarter } }` as details. Everything else is as computed, also a date in a period that was
 * closed elsewhere. `inClosedYear` is what to do when the booking date lies in a closed fiscal year; without it the
 * advice is a manual entry.
 *
 * Call it with the period guard held, and give the result to `recordVatCorrection` after booking.
 */
export async function placeVat(tx: Tx, ctx: Ctx, input: { vatDate: string; bookingDate: string; lines: readonly BookedLine[]; vatCorrection?: boolean; inClosedYear?: string }): Promise<VatPlacement> {
  const quarter = await changedReturn(tx, ctx, input);
  if (!quarter) {
    if (input.vatCorrection) {
      throw new ServiceError(
        'validation',
        inReturn(input.lines)
          ? `De btw van deze boeking hoort bij ${quarterLabel(quarterOf(input.vatDate))}. Daarvan is in Daelder geen btw-aangifte afgesloten, dus dit is geen correctie. Boek zonder die bevestiging.`
          : 'Deze boeking heeft geen btw voor de aangifte, dus dit is geen correctie. Boek zonder die bevestiging.',
      );
    }
    return { vatDate: input.vatDate, corrects: null };
  }
  assertInTime(quarter);
  // Confirming would not help: an imported period and a closed fiscal year take no entry at all.
  const refusal = await importRefusal(tx, ctx, input.bookingDate);
  if (refusal) throw refusal;
  await refuseClosedYear(tx, ctx, quarter, input.bookingDate, input.inClosedYear);
  if (!input.vatCorrection) askConfirmation(quarter, 'Deze boeking');
  return onQuarter(tx, ctx.administrationId, quarter, input.bookingDate);
}

async function refuseClosedYear(tx: Tx, ctx: Ctx, quarter: Quarter, bookingDate: string, advice?: string): Promise<void> {
  if (!(await closedPeriods(tx, ctx)).isClosed(bookingDate, false)) return;
  const instead = advice ?? `Maak een memoriaalboeking in een open boekjaar en kies daarbij het kwartaal dat ze verbetert: ${quarterLabel(quarter)}.`;
  throw new ServiceError('validation', `${alreadyClosed(quarter)}, en ${formatDateNl(bookingDate)} ligt in een afgesloten boekjaar. ${instead}`);
}

/** The same for a booking of which the user names the quarter it corrects, like a memoriaal. */
export async function placeVatOnQuarter(tx: Tx, ctx: Ctx, input: { quarter: QuarterRef; bookingDate: string; lines: readonly BookedLine[] }): Promise<VatPlacement> {
  const quarter = await requireCorrectableQuarter(tx, ctx.administrationId, input.quarter);
  if (!inReturn(input.lines)) {
    throw new ServiceError('validation', `Een correctie op de btw van ${quarterLabel(quarter)} heeft minstens één regel met een btw-code voor de aangifte nodig.`);
  }
  return onQuarter(tx, ctx.administrationId, quarter, input.bookingDate);
}

/**
 * Refuses an entry with VAT that names no quarter, on a date in a quarter whose return is closed in the app, and says
 * what to do about it (B250). Nothing for a quarter closed elsewhere, one that cannot be corrected any more, a closed
 * fiscal year or an imported day: naming the quarter would not help there, and the database refuses the entry.
 */
export async function refuseUnnamedCorrection(tx: Tx, ctx: Ctx, input: { bookingDate: string; lines: readonly BookedLine[] }): Promise<void> {
  const quarter = quarterOf(input.bookingDate);
  if (!(await hasReturn(tx, ctx.administrationId, quarter)) || !(await takesCorrection(tx, ctx, quarter, input.bookingDate))) return;
  const codes = inReturn(input.lines) ? '' : ' en geef de regels een btw-code';
  throw new ServiceError(
    'validation',
    `De btw-periode van deze boeking is afgesloten, met de btw-aangifte over ${quarterLabel(quarter)}. Verbetert de boeking die aangifte, kies dan ${quarterLabel(quarter)} bij 'Verbetert de btw-aangifte over'${codes}. Is het geen correctie, kies dan een datum in een kwartaal waarvan de btw nog open is.`,
  );
}

/** What the reversal of an entry with VAT for a return corrects (B254). */
export interface ReversalTarget {
  quarter: Quarter;
  /** The quarter of its rubric 3b. */
  rubric3bPeriodStart: string;
  /** The entry is itself a correction, and in no return or supplement yet. */
  open: boolean;
  /** False when the quarter was reopened since: it takes no correction until it is closed again. */
  hasReturn: boolean;
}

/**
 * Which quarter the reversal of an entry corrects (B254); null when it is no correction. The entry must have VAT for a
 * return. An ordinary entry: the quarter of its VAT date. A correction that is open or went into a supplement: the
 * quarter it corrects. A correction that went along in the return of a later quarter: that later quarter, but its 3b
 * stays where it was. The database checks the same (0045_reversal_corrects_quarter.sql).
 */
export async function reversalTarget(tx: Tx, administrationId: string, entry: { id: string; vatDate: string }): Promise<ReversalTarget | null> {
  const [correction] = await tx
    .select({ periodStart: vatCorrections.periodStart, rubric3bPeriodStart: vatCorrections.rubric3bPeriodStart, kind: vatReturns.kind, declaredOver: vatReturns.periodStart })
    .from(vatCorrections)
    .leftJoin(vatReturns, and(eq(vatReturns.administrationId, vatCorrections.administrationId), eq(vatReturns.id, vatCorrections.declaredInVatReturnId)))
    .where(and(eq(vatCorrections.administrationId, administrationId), eq(vatCorrections.entryId, entry.id)));
  if (!correction) {
    const quarter = quarterOf(entry.vatDate);
    return (await hasReturn(tx, administrationId, quarter)) ? { quarter, rubric3bPeriodStart: quarter.start, open: false, hasReturn: true } : null;
  }
  const quarter = quarterOf(correction.kind === 'return' ? correction.declaredOver! : correction.periodStart);
  return { quarter, rubric3bPeriodStart: correction.rubric3bPeriodStart ?? quarter.start, open: correction.kind === null, hasReturn: await hasReturn(tx, administrationId, quarter) };
}

/** The refusal of a quarter that ended too long ago (B250). */
const termPassedText = (quarter: Quarter) => `De btw van ${quarterLabel(quarter)} is niet meer te corrigeren: dat kon tot en met ${formatDateNl(correctableThrough(quarter.end))}.`;

/**
 * Whether the reversal is refused because its quarter ended too long ago (B250). Together with a correction that is still
 * open nothing changes in a return, so that has no time limit.
 */
export const reversalTermPassed = (target: ReversalTarget): boolean => target.hasReturn && !target.open && !isCorrectable(target.quarter.end, today());

/** Why such an entry cannot be reversed any more, and what is still possible: the same before and in the refusal. */
export const reversalTermPassedText = (quarter: Quarter) =>
  `${termPassedText(quarter)} De tegenboeking zou zo'n correctie zijn, dus tegenboeken kan niet meer. Klopt de boeking niet, herstel dan de kosten of de omzet met een memoriaalboeking zonder btw-code in een open periode. De btw blijft zoals ze is aangegeven.`;

/** Why the reversal of a correction has to wait. */
export const reopenedQuarterText = (quarter: QuarterRef) => `Deze boeking is een correctie op ${quarterLabel(quarter)}, en dat kwartaal is heropend. Sluit het eerst weer af; daarna kun je tegenboeken.`;

/**
 * Where the VAT of a reversal goes. `vatDate` is the VAT date when it is no correction; `hasVat` says whether the entry
 * has VAT for a return. For a correction it asks for `vatCorrection` like `placeVat`. `fixedDate`: the flow cannot move
 * the reversal out of a closed fiscal year, so the advice is a manual entry.
 */
export async function placeReversal(
  tx: Tx,
  ctx: Ctx,
  input: { original: { id: string; vatDate: string }; hasVat: boolean; vatDate: string; bookingDate: string; vatCorrection?: boolean; fixedDate?: boolean },
): Promise<VatPlacement> {
  const target = input.hasVat ? await reversalTarget(tx, ctx.administrationId, input.original) : null;
  if (!target) {
    if (input.vatCorrection) throw new ServiceError('validation', 'Deze tegenboeking verandert geen btw-aangifte die in Daelder is afgesloten, dus ze is geen correctie. Boek tegen zonder die bevestiging.');
    return { vatDate: input.vatDate, corrects: null };
  }
  if (!target.hasReturn) throw new ServiceError('validation', reopenedQuarterText(target.quarter));
  if (reversalTermPassed(target)) throw new ServiceError('validation', reversalTermPassedText(target.quarter));
  const refusal = await importRefusal(tx, ctx, input.bookingDate, { reversal: true });
  if (refusal) throw refusal;
  await refuseClosedYear(tx, ctx, target.quarter, input.bookingDate, input.fixedDate ? undefined : 'Kies voor de tegenboeking een datum in een open boekjaar.');
  if (!input.vatCorrection) askConfirmation(target.quarter, 'Deze tegenboeking');
  return { ...(await onQuarter(tx, ctx.administrationId, target.quarter, input.bookingDate)), rubric3bPeriodStart: target.rubric3bPeriodStart };
}

/** Stores which quarter a new entry corrects, in the transaction that made the entry; nothing for an ordinary booking. */
export async function recordVatCorrection(tx: Tx, ctx: Ctx, input: { entryId: string; placement: VatPlacement; lines: readonly BookedLine[] }): Promise<void> {
  const { corrects, rubric3bPeriodStart } = input.placement;
  if (!corrects) return;
  const has3b = input.lines.some((l) => l.vatRubric === '3b');
  await tx.insert(vatCorrections).values({
    administrationId: ctx.administrationId,
    entryId: input.entryId,
    periodStart: corrects.start,
    rubric3bPeriodStart: has3b ? (rubric3bPeriodStart ?? corrects.start) : null,
  });
}

/** The quarter an entry corrects; null for an ordinary entry. */
export async function correctedQuarterOf(tx: Tx, administrationId: string, entryId: string | null): Promise<QuarterRef | null> {
  if (!entryId) return null;
  const [row] = await tx.select({ start: vatCorrections.periodStart }).from(vatCorrections).where(and(eq(vatCorrections.administrationId, administrationId), eq(vatCorrections.entryId, entryId)));
  return row ? quarterRef(quarterOf(row.start)) : null;
}

/**
 * Whether this reversal undid a correction before it was in a return or supplement: both are corrections on the same
 * quarter that were declared together, or not yet. `reopened`: that quarter has no return now. Null when it did not.
 */
export async function undoneCorrection(tx: Tx, administrationId: string, entryId: string, reversalId: string): Promise<{ reopened: boolean } | null> {
  const rows = await tx
    .select({ start: vatCorrections.periodStart, declaredIn: vatCorrections.declaredInVatReturnId })
    .from(vatCorrections)
    .where(and(eq(vatCorrections.administrationId, administrationId), inArray(vatCorrections.entryId, [entryId, reversalId])));
  const [a, b] = rows;
  if (!a || !b || a.start !== b.start || a.declaredIn !== b.declaredIn) return null;
  return { reopened: !(await hasReturn(tx, administrationId, quarterOf(a.start))) };
}

// ===== Reading corrections =====

const rubricEffects = z
  .array(z.object({ rubric: z.enum(RUBRICS), baseCents: z.number().int(), vatCents: z.number().int() }))
  .describe('Effect per rubriek in centen, positief zoals op de aangifte; alleen rubrieken die veranderen.');

export const correctionEntrySchema = z.object({
  journalEntryId: z.uuid(),
  entryNo: z.number().int(),
  date: z.string(),
  vatDate: z.string(),
  countsFrom: z.string().describe('De dag vanaf wanneer een aangifte de correctie kan meenemen, en waarop haar 3b-bedrag op de ICP-lijst staat: de btw-datum, of bij een tegenboeking niet eerder dan die van de correctie die ze tegenboekt.'),
  description: z.string(),
  /** What it belongs to: the kind of booking and its document, transaction or manual entry. */
  sourceType: z.string(),
  purchaseDocumentId: z.uuid().nullable(),
  salesInvoiceId: z.uuid().nullable(),
  bankTransactionId: z.uuid().nullable(),
  manualEntryId: z.uuid().nullable(),
  /** The day it was booked. */
  bookedOn: z.string(),
  rubrics: rubricEffects,
  netVatCents: z.number().int(),
});

export const correctionGroupSchema = z.object({
  /** The quarter that is corrected. */
  ...quarterSchema.shape,
  periodStart: z.string(),
  periodEnd: z.string(),
  entries: z.array(correctionEntrySchema),
  rubrics: rubricEffects,
  netVatCents: z.number().int().describe('Per saldo: verschil in verschuldigde btw min verschil in voorbelasting, in centen. Positief is te betalen.'),
});
export type CorrectionGroup = z.infer<typeof correctionGroupSchema>;

/** Until when the corrections can go in a return or a supplement, for every place that shows them (B250). */
export const correctionTermFields = {
  correctableThrough: z.string().describe('Laatste dag waarop dit kwartaal te corrigeren is: vijf jaar na het jaar van het kwartaal.'),
  termPassed: z.boolean().describe('True als die dag voorbij is. Daelder weigert dan niets, maar geef termNotice door voordat er iets wordt aangegeven.'),
  termNotice: z.string().nullable().describe('Wat de gebruiker na die dag eerst moet vragen, en wat er kan als aangeven niet meer kan. Null zolang het op tijd is, en als er niets aan te geven is.'),
};

export const openCorrectionGroupSchema = correctionGroupSchema.extend({
  verdict: z
    .enum(['nothing_to_declare', 'may_join', 'supplement'] satisfies CorrectionVerdict[])
    .describe('may_join: per saldo hooguit EUR 1.000, mag mee in de volgende aangifte als de gebruiker dat bij het afsluiten kiest. supplement: meer dan EUR 1.000, gaat nooit mee en vraagt een suppletie. nothing_to_declare: er komt niets van in een aangifte, bijvoorbeeld alleen rubriek 3b.'),
  supplementDueDate: z.string().nullable().describe('Uiterste dag voor een suppletie: acht weken na de dag waarop de eerste open correctie is geboekt, of eerder als de fout eerder is gezien. Verplicht is een suppletie alleen bij verdict supplement. Null bij nothing_to_declare.'),
  joinsQuarter: quarterSchema.nullable().describe('Het kwartaal van de aangifte waarin ze mee kunnen: het eerste zonder aangifte, of een later kwartaal als daar een btw-datum van deze correcties in ligt. Een correctie gaat nooit mee in een aangifte over een kwartaal van voor haar btw-datum. Null bij verdict supplement.'),
  ...correctionTermFields,
});
export type OpenCorrectionGroup = z.infer<typeof openCorrectionGroupSchema>;

/** A group with the journal lines behind it, as closing needs them. */
export interface LoadedCorrections<T extends CorrectionGroup = CorrectionGroup> {
  group: T;
  lines: VatClosingLineInput[];
  /** The first day on which a return can take all of them: see `app.vat_correction_counts_from`. */
  countsFrom: string;
}

/** One journal line for `buildVatClosing`, as the queries here and in closing.ts select it. */
export interface VatLineRow extends Record<string, unknown> {
  amount_cents: string;
  vat_rubric: string | null;
  vat_component: string | null;
  system_role: string | null;
}
export const toClosingLine = (l: VatLineRow): VatClosingLineInput => ({
  amountCents: Number(l.amount_cents),
  vatRubric: l.vat_rubric as Rubric | null,
  vatComponent: l.vat_component as VatComponent | null,
  account: l.system_role === 'vat_payable' || l.system_role === 'vat_receivable' ? l.system_role : 'other',
});

interface CorrectionLineRow extends VatLineRow {
  entry_id: string;
  period_start: string;
  entry_no: string;
  date: string;
  vat_date: string;
  description: string;
  source_type: JournalSourceType;
  purchase_document_id: string | null;
  sales_invoice_id: string | null;
  bank_transaction_id: string | null;
  manual_entry_id: string | null;
  booked_on: string;
  counts_from: string;
}

function effects(lines: readonly RubricLine[]): Pick<CorrectionGroup, 'rubrics' | 'netVatCents'> {
  const totals = sumByRubric(lines);
  return {
    rubrics: RUBRICS.map((rubric) => ({ rubric, ...totals.rubrics[rubric] })).filter((r) => r.baseCents !== 0 || r.vatCents !== 0),
    netVatCents: totals.totalCents,
  };
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups];
}

/**
 * The last day for a supplement with these corrections: eight weeks after the first was booked (B252), but not after the
 * last day on which the quarter can be corrected (B250).
 */
export function dueDateOf(group: { entries: readonly Pick<CorrectionGroup['entries'][number], 'bookedOn'>[]; periodEnd: string }): string {
  const due = supplementDueDate(group.entries.map((e) => e.bookedOn).sort()[0]!);
  const last = correctableThrough(group.periodEnd);
  return due < last ? due : last;
}

/** The corrections that meet `where` (on `vat_corrections c`), per corrected quarter, oldest first. */
async function loadGroups(tx: Tx, administrationId: string, where: ReturnType<typeof sql>): Promise<LoadedCorrections[]> {
  const { rows } = await tx.execute<CorrectionLineRow>(sql`
    select c.entry_id, c.period_start::text, e.entry_no::text, e.date::text, e.vat_date::text, e.description, e.source_type,
           e.purchase_document_id, e.sales_invoice_id, e.bank_transaction_id, e.manual_entry_id,
           (e.created_at at time zone 'Europe/Amsterdam')::date::text as booked_on, app.vat_correction_counts_from(c.administration_id, c.entry_id)::text as counts_from,
           l.amount_cents::text, l.vat_rubric, l.vat_component, a.system_role
      from vat_corrections c
      join journal_entries e on e.administration_id = c.administration_id and e.id = c.entry_id
      join journal_lines l on l.administration_id = e.administration_id and l.entry_id = e.id
      join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where c.administration_id = ${administrationId}::uuid and ${where}
       and (l.vat_rubric is not null or a.system_role in ('vat_payable', 'vat_receivable'))
     order by c.period_start, e.entry_no, l.line_no`);
  return groupBy(rows, (r) => r.period_start).map(([start, ofQuarter]) => {
    const q = quarterOf(start);
    const lines = ofQuarter.map(toClosingLine);
    const entries = groupBy(ofQuarter, (r) => r.entry_id).map(([journalEntryId, ofEntry]) => {
      const e = ofEntry[0]!;
      return {
        journalEntryId,
        entryNo: Number(e.entry_no),
        date: e.date,
        vatDate: e.vat_date,
        countsFrom: e.counts_from,
        description: e.description,
        sourceType: e.source_type,
        purchaseDocumentId: e.purchase_document_id,
        salesInvoiceId: e.sales_invoice_id,
        bankTransactionId: e.bank_transaction_id,
        manualEntryId: e.manual_entry_id,
        bookedOn: e.booked_on,
        ...effects(ofEntry.map(toClosingLine)),
      };
    });
    return { group: { ...quarterRef(q), periodStart: q.start, periodEnd: q.end, entries, ...effects(lines) }, lines, countsFrom: ofQuarter.map((r) => r.counts_from).sort().at(-1)! };
  });
}

/**
 * The corrections that are in no return or supplement yet, per corrected quarter, with what can happen to them (B251).
 * A quarter that was reopened has none: its corrections count again once it is closed. `through`: only the corrected
 * quarters whose corrections can all go along in the return of the quarter ending on that day. They go together or not at
 * all, so when one of them counts from a later day, all of them wait for the return of that later quarter (B261).
 */
export async function loadOpenCorrections(tx: Tx, administrationId: string, only: { periodStart?: string; through?: string } = {}): Promise<LoadedCorrections<OpenCorrectionGroup>[]> {
  const first = await firstQuarterWithoutReturn(tx, administrationId);
  if (!first) return [];
  const groups = await loadGroups(
    tx,
    administrationId,
    sql`c.declared_in_vat_return_id is null
        and exists (select 1 from vat_returns r where r.administration_id = c.administration_id and r.period_start = c.period_start and r.kind = 'return' and r.reopened_at is null)
        ${only.periodStart ? sql`and c.period_start = ${only.periodStart}::date` : sql``}`,
  );
  return groups.filter((g) => only.through === undefined || g.countsFrom <= only.through).map(({ group, lines, countsFrom }) => {
    const { verdict } = correctionVerdict(lines);
    return {
      lines,
      countsFrom,
      group: {
        ...group,
        verdict,
        supplementDueDate: verdict === 'nothing_to_declare' ? null : dueDateOf(group),
        joinsQuarter: verdict === 'supplement' ? null : quarterRef(joiningQuarter(first, countsFrom)),
        ...correctionTerm(group.periodEnd, today(), verdict === 'nothing_to_declare' ? 'nothing' : 'open'),
      },
    };
  });
}

/** The corrections that went into this return or supplement, per corrected quarter. */
export async function loadDeclaredCorrections(tx: Tx, administrationId: string, vatReturnId: string): Promise<CorrectionGroup[]> {
  return (await loadGroups(tx, administrationId, sql`c.declared_in_vat_return_id = ${vatReturnId}::uuid`)).map((g) => g.group);
}

/** These corrections, per corrected quarter. */
export async function loadCorrectionsOf(tx: Tx, administrationId: string, entryIds: readonly string[]): Promise<CorrectionGroup[]> {
  if (entryIds.length === 0) return [];
  const ids = sql.join(entryIds.map((id) => sql`${id}::uuid`), sql`, `);
  return (await loadGroups(tx, administrationId, sql`c.entry_id in (${ids})`)).map((g) => g.group);
}

// ===== Open corrections in the reports (B256) =====

/** What is open on one quarter, without the bookings themselves. */
export const openCorrectionSummarySchema = z.object({
  ...quarterSchema.shape,
  count: z.number().int().describe('Aantal open correcties.'),
  netVatCents: openCorrectionGroupSchema.shape.netVatCents,
  verdict: openCorrectionGroupSchema.shape.verdict,
  supplementDueDate: openCorrectionGroupSchema.shape.supplementDueDate,
  joinsQuarter: openCorrectionGroupSchema.shape.joinsQuarter,
  ...correctionTermFields,
  message: z.string().describe('Wat er open staat en wat ermee gebeurt, in gewone woorden, met termNotice erbij. Geef dit door.'),
});
export type OpenCorrectionSummary = z.infer<typeof openCorrectionSummarySchema>;

export function summarizeOpen(group: OpenCorrectionGroup): OpenCorrectionSummary {
  const { year, quarter, netVatCents, verdict, supplementDueDate, joinsQuarter, correctableThrough, termPassed, termNotice } = group;
  const summary = { year, quarter, count: group.entries.length, netVatCents, verdict, supplementDueDate, joinsQuarter, correctableThrough, termPassed, termNotice };
  return { ...summary, message: openCorrectionsText(summary) };
}

export const periodOpenCorrectionsSchema = correctionGroupSchema.extend({
  entries: correctionGroupSchema.shape.entries.describe('De open correcties die vanaf een dag in deze periode tellen (countsFrom): de btw-datum, of bij een tegenboeking niet eerder dan die van de correctie die ze tegenboekt.'),
  netVatCents: correctionGroupSchema.shape.netVatCents.describe('Per saldo van deze entries: verschil in verschuldigde btw min verschil in voorbelasting. Positief is te betalen.'),
  onQuarter: openCorrectionSummarySchema.describe('Alles wat op het verbeterde kwartaal open staat, ook wat buiten deze periode telt. Daarover gaan verdict en de uiterste dag.'),
});
export type PeriodOpenCorrections = z.infer<typeof periodOpenCorrectionsSchema>;

/**
 * The open corrections that count from a day in the period, per corrected quarter (B262): a correction and its reversal
 * stand together, as on the ICP list. The verdict is over all that is open on that quarter.
 */
export async function loadOpenCorrectionsIn(tx: Tx, administrationId: string, period: Period): Promise<PeriodOpenCorrections[]> {
  return (await loadOpenCorrections(tx, administrationId)).flatMap(({ group }) => {
    const entries = group.entries.filter((e) => e.countsFrom >= period.from && e.countsFrom <= period.to);
    if (entries.length === 0) return [];
    const { year, quarter, periodStart, periodEnd } = group;
    const total = (rubric: Rubric, amount: 'baseCents' | 'vatCents') => sumCents(entries.flatMap((e) => e.rubrics.filter((r) => r.rubric === rubric).map((r) => r[amount])));
    const rubrics = RUBRICS.map((rubric) => ({ rubric, baseCents: total(rubric, 'baseCents'), vatCents: total(rubric, 'vatCents') })).filter((r) => r.baseCents !== 0 || r.vatCents !== 0);
    return [{ year, quarter, periodStart, periodEnd, entries, rubrics, netVatCents: sumCents(entries.map((e) => e.netVatCents)), onQuarter: summarizeOpen(group) }];
  });
}

// ===== Declaring corrections =====

/** The choice at closing: whether the corrections on this quarter go along (B251). */
export const correctionChoicesInput = z.array(quarterInput.extend({ include: z.boolean() })).max(100);
export type CorrectionChoice = z.output<typeof correctionChoicesInput>[number];

export interface ChosenCorrections {
  /** What goes into the return. */
  along: LoadedCorrections<OpenCorrectionGroup>[];
  /** The quarters that still need a choice. */
  undecided: QuarterRef[];
}

/**
 * Which of the waiting corrections go into the return that is being closed (B251). What declares nothing goes along by
 * itself, what needs a supplement never does, and for the rest the user chooses. A choice for any other quarter is refused.
 */
export function chooseCorrections(waiting: readonly LoadedCorrections<OpenCorrectionGroup>[], choices: readonly CorrectionChoice[]): ChosenCorrections {
  const same = (a: QuarterRef) => (b: QuarterRef) => a.year === b.year && a.quarter === b.quarter;
  for (const [i, c] of choices.entries()) {
    const group = waiting.find((w) => same(c)(w.group))?.group;
    if (group?.verdict === 'supplement') {
      throw new ServiceError('validation', `De correcties op ${quarterLabel(c)} zijn per saldo meer dan EUR 1.000. Die gaan niet mee in deze aangifte: daarvoor is een suppletie nodig.`);
    }
    if (group?.verdict !== 'may_join') throw new ServiceError('validation', `Er staan geen correcties op ${quarterLabel(c)} open die mee kunnen in deze aangifte.`);
    if (choices.findIndex(same(c)) !== i) throw new ServiceError('validation', `Geef voor ${quarterLabel(c)} één keer op of de correcties meegaan.`);
  }
  const include = (g: OpenCorrectionGroup) => g.verdict === 'nothing_to_declare' || (g.verdict === 'may_join' && choices.some((c) => same(g)(c) && c.include));
  return {
    along: waiting.filter((w) => include(w.group)),
    undecided: waiting.filter((w) => w.group.verdict === 'may_join' && !choices.some(same(w.group))).map((w) => quarterRef(w.group)),
  };
}

/**
 * Links corrections to the return that was just made. In its own top-level transaction, never in a savepoint: the
 * database compares the transaction, and checks at commit that a quarter goes along as a whole or not at all.
 */
export async function declareCorrections(tx: Tx, administrationId: string, vatReturnId: string, groups: readonly CorrectionGroup[]): Promise<void> {
  const ids = groups.flatMap((g) => g.entries.map((e) => e.journalEntryId));
  if (ids.length === 0) return;
  await tx
    .update(vatCorrections)
    .set({ declaredInVatReturnId: vatReturnId })
    .where(and(eq(vatCorrections.administrationId, administrationId), inArray(vatCorrections.entryId, ids)));
}

/**
 * Makes the corrections of a reopened return open again (B255), after the return is marked as reopened and in the same
 * transaction. Owner role only. Returns how many there were.
 */
export async function reopenCorrections(tx: Tx, administrationId: string, vatReturnId: string): Promise<number> {
  const rows = await tx
    .update(vatCorrections)
    .set({ declaredInVatReturnId: null })
    .where(and(eq(vatCorrections.administrationId, administrationId), eq(vatCorrections.declaredInVatReturnId, vatReturnId)))
    .returning({ id: vatCorrections.entryId });
  return rows.length;
}
