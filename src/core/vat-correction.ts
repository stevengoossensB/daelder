import { type Cents, formatEuro, sumCents } from './money';
import { type IcpLine, type IcpList, type IcpRow, type Period, icpList } from './reports';
import { formatDateNl } from './sales-invoice';
import { RUBRICS } from './vat';
import { quarterOf, shiftDate } from './vat-closing';
import { type ClosedVatRange, vatClosedOn } from './vat-period';
import { type RubricLine, sumByRubric } from './vat-report';

/**
 * Corrections on a VAT quarter whose return is closed (B250-B253). Pure functions: the services gather the
 * journal lines of the corrections and store the result. The return itself, with or without corrections, and the
 * supplement are in vat-closing.ts.
 */

// ===== Dates =====

/**
 * The VAT date of a correction (B250): always in the first quarter without a return, so that it belongs to the
 * next return and corrections cannot be spread over two quarters.
 */
export function correctionVatDate(bookingDate: string, firstQuarterWithoutReturn: { start: string; end: string }): string {
  const { start, end } = firstQuarterWithoutReturn;
  if (bookingDate < start) return start;
  return bookingDate > end ? end : bookingDate;
}

/** The last day on which the quarter ending on `periodEnd` can be corrected: five years after its year (B250). */
export function correctableThrough(periodEnd: string): string {
  return `${quarterOf(periodEnd).year + 5}-12-31`;
}

/** Whether the quarter ending on `periodEnd` can still be corrected on the day `today`. */
export function isCorrectable(periodEnd: string, today: string): boolean {
  return today <= correctableThrough(periodEnd);
}

/** Until when corrections on a quarter are taken, and what to do after that day. */
export interface CorrectionTerm {
  correctableThrough: string;
  /** That day has passed. The app still takes the choice or the supplement, but says what to ask first. */
  termPassed: boolean;
  /** The text for that, the same in every place; null in time, and when there is nothing to declare. */
  termNotice: string | null;
}

/**
 * The term of corrections on the quarter ending on `periodEnd` that are not filed yet (B250). `what`: they are still
 * open, they are in a supplement that is closed but not filed, or no amount of them has to be filed any more.
 */
export function correctionTerm(periodEnd: string, today: string, what: 'open' | 'closed_supplement' | 'nothing' = 'open'): CorrectionTerm {
  const last = correctableThrough(periodEnd);
  const termPassed = !isCorrectable(periodEnd, today);
  const { year, quarter } = quarterOf(periodEnd);
  const otherwise = what === 'closed_supplement' ? 'laat de suppletie dan heropenen en boek de correcties tegen' : 'boek dan tegen wat hier open staat';
  const termNotice =
    `De Belastingdienst neemt correcties aan tot en met vijf jaar na het jaar van het kwartaal. Voor Q${quarter} ${year} was dat ${formatDateNl(last)}, en die dag is voorbij. ` +
    `De Belastingdienst zegt niet duidelijk of een correctie dan nog mee kan in een aangifte of een suppletie. Vraag dat aan de BelastingTelefoon voordat je iets aangeeft. Kan het niet meer, ${otherwise}.`;
  return { correctableThrough: last, termPassed, termNotice: termPassed && what !== 'nothing' ? termNotice : null };
}

/** Where VAT can still go. */
export interface VatCalendar {
  /** Why a date takes no VAT entries any more, or null when it still does. */
  closedOn: (date: string) => string | null;
  /** The VAT date of a correction on the quarter of `date`, booked on `bookingDate`; null when that quarter has no return closed in the app. */
  correctionOn: (date: string, bookingDate: string) => string | null;
}

export function vatCalendar(ranges: readonly ClosedVatRange[]): VatCalendar {
  const returns = ranges.filter((r) => r.isReturn);
  const last = returns.map((r) => r.to).sort().at(-1);
  return {
    closedOn: (date) => vatClosedOn(ranges, date),
    correctionOn: (date, bookingDate) => (last && returns.some((r) => r.from <= date && date <= r.to) ? correctionVatDate(bookingDate, quarterOf(shiftDate(last, 1))) : null),
  };
}

/** The last day for the supplement: eight weeks after the first open correction was booked (B252). */
export function supplementDueDate(firstBookedOn: string): string {
  return shiftDate(firstBookedOn, 56);
}

/** The last day to file a supplement without interest: within three months after the year of the quarter (B252). */
export function interestFreeThrough(periodEnd: string): string {
  return `${quarterOf(periodEnd).year + 1}-03-31`;
}

// ===== The limit =====

/** Up to and including this net amount, to pay or to get back, corrections may go along in the next return (B251). */
export const CORRECTION_LIMIT_CENTS: Cents = 100_000;

/**
 * - `nothing_to_declare`: no amount would enter a return, for example only 3b (B253).
 * - `may_join`: may go along in the next return; the user chooses.
 * - `supplement`: above the limit, never along in a return.
 */
export type CorrectionVerdict = 'nothing_to_declare' | 'may_join' | 'supplement';

export interface CorrectionBalance {
  /** VAT due minus input VAT, exact: positive is to pay. */
  netVatCents: Cents;
  verdict: CorrectionVerdict;
}

/**
 * What can happen with the corrections on one quarter (B251). `lines` are the journal lines of all corrections
 * that are open on that quarter; lines without a rubric do not count.
 */
export function correctionVerdict(lines: readonly RubricLine[]): CorrectionBalance {
  const { rubrics, totalCents: netVatCents } = sumByRubric(lines);
  if (Math.abs(netVatCents) > CORRECTION_LIMIT_CENTS) return { netVatCents, verdict: 'supplement' };
  const hasAmount = RUBRICS.some((r) => r !== '3b' && (rubrics[r].baseCents !== 0 || rubrics[r].vatCents !== 0));
  return { netVatCents, verdict: hasAmount ? 'may_join' : 'nothing_to_declare' };
}

/** The corrections that are open on one quarter, as the reports show them. */
export interface OpenCorrections extends CorrectionBalance, CorrectionTerm {
  year: number;
  quarter: number;
  /** The number of corrections. */
  count: number;
  /** The quarter whose return they may go along in; null for `supplement`. */
  joinsQuarter: { year: number; quarter: number } | null;
  /** The last day for a supplement; null for `nothing_to_declare`. */
  supplementDueDate: string | null;
}

/** What is open on a quarter and what happens to it, in Dutch (B256). */
export function openCorrectionsText(c: OpenCorrections): string {
  const label = (q: { year: number; quarter: number } | null) => (q ? `Q${q.quarter} ${q.year}` : 'het volgende kwartaal');
  const one = c.count === 1;
  const open = `Op ${label(c)} ${one ? 'staat 1 correctie' : `staan ${c.count} correcties`} open`;
  const term = c.termNotice ? ` ${c.termNotice}` : '';
  if (c.verdict === 'nothing_to_declare') return `${open}, maar er verandert geen bedrag in een aangifte. Ze ${one ? 'telt' : 'tellen'} als verwerkt zodra je ${label(c.joinsQuarter)} afsluit.`;
  const net = c.netVatCents === 0 ? 'geen btw' : `${formatEuro(Math.abs(c.netVatCents))} ${c.netVatCents > 0 ? 'te betalen' : 'terug'}`;
  return `${open}, per saldo ${net}. ${
    c.verdict === 'supplement'
      ? `Dat is meer dan EUR 1.000, dus er is een suppletie nodig: uiterlijk ${formatDateNl(c.supplementDueDate!)}, of eerder als je de fout eerder zag.`
      : `Bij het afsluiten van ${label(c.joinsQuarter)} kies je of die ${one ? 'meegaat' : 'meegaan'} in die aangifte. Je kunt er ook een suppletie van maken.`
  }${term}`;
}

// ===== Rubric 3b and the ICP return =====

/**
 * Rubric 3b of a quarter as it should be, for the letter and the supplement (B253). `filed3bCents` is the exact base
 * in the regular return, not in a supplement: that already has corrections in it. `corrections3b` are the lines of
 * every correction on 3b of the quarter, open or declared; other rubrics do not count.
 */
export function rubric3bOfQuarter(filed3bCents: Cents, corrections3b: readonly RubricLine[]): Cents {
  return sumCents([filed3bCents, sumByRubric(corrections3b).rubrics['3b'].baseCents]);
}

export interface IcpCorrectionLine extends Omit<IcpLine, 'vatDate'> {
  /** The first day of the quarter whose 3b changes. */
  periodStart: string;
}

export interface IcpCorrectionRow extends IcpRow {
  year: number;
  quarter: number;
  periodStart: string;
}

/**
 * The lines for rubric 2a of the ICP return (B253): per corrected quarter and VAT id the amount to add (plus) or
 * take off (minus), grouped like the ICP list itself. What adds up to zero is left out: there is nothing to correct.
 */
export function icpCorrections(lines: readonly IcpCorrectionLine[]): IcpCorrectionRow[] {
  const starts = [...new Set(lines.map((l) => l.periodStart))].sort();
  return starts.flatMap((periodStart) => {
    const { year, quarter, start, end } = quarterOf(periodStart);
    const ofQuarter = lines.filter((l) => l.periodStart === periodStart).map((l) => ({ ...l, vatDate: periodStart }));
    return icpList(ofQuarter, { from: start, to: end })
      .items.filter((i) => i.servicesCents !== 0)
      .map((i) => ({ year, quarter, periodStart, ...i }));
  });
}

export interface IcpReturn extends IcpList {
  /** For rubric 2a: the corrections with a VAT date in the period. Not in `items` and the totals. */
  corrections: IcpCorrectionRow[];
}

/**
 * The ICP list of a period (B253). `corrects` is the first day of the quarter whose 3b a line changes, or null for an
 * ordinary entry. A line of a correction is not in the list itself, but apart for rubric 2a, whether or not the
 * correction is declared: the ICP return follows the day it was booked, not the VAT return.
 */
export function icpReturn(lines: readonly (IcpLine & { corrects: string | null })[], period: Period): IcpReturn {
  const inList = lines.filter((l) => l.corrects === null);
  const corrections = lines.flatMap((l) => (l.corrects !== null && l.vatDate >= period.from && l.vatDate <= period.to ? [{ ...l, periodStart: l.corrects }] : []));
  return { ...icpList(inList, period), corrections: icpCorrections(corrections) };
}
