/**
 * Dates and VAT periods (docs/beslissingen-belgie.md BE5). A Belgian business files its VAT return per
 * quarter or per month; the fiscal year is the calendar year.
 */

export type VatPeriodKind = 'month' | 'quarter';

export class PeriodError extends Error {}

export interface VatPeriod {
  kind: VatPeriodKind;
  year: number;
  /** 1-4 for a quarter, 1-12 for a month. */
  number: number;
  /** First and last day, inclusive (YYYY-MM-DD). */
  start: string;
  end: string;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function parseIso(date: string): Date {
  const m = ISO.exec(date);
  if (!m) throw new PeriodError(`Not an ISO date: ${date}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.toISOString().slice(0, 10) !== date) throw new PeriodError(`Not a valid date: ${date}`);
  return d;
}

/** The ISO date `days` days after (or before) `date`. */
export function shiftDate(date: string, days: number): string {
  const d = parseIso(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const periodsPerYear = (kind: VatPeriodKind): number => (kind === 'month' ? 12 : 4);

export function vatPeriod(kind: VatPeriodKind, year: number, number: number): VatPeriod {
  if (!Number.isInteger(year) || year < 1000 || year > 9998 || !Number.isInteger(number) || number < 1 || number > periodsPerYear(kind)) {
    throw new PeriodError(`No ${kind} ${number} in ${year}`);
  }
  const months = 12 / periodsPerYear(kind);
  const first = (number - 1) * months + 1;
  const next = first + months;
  const start = `${pad(year, 4)}-${pad(first)}-01`;
  const end = shiftDate(next > 12 ? `${pad(year + 1, 4)}-01-01` : `${pad(year, 4)}-${pad(next)}-01`, -1);
  return { kind, year, number, start, end };
}

/** The VAT period that contains `date`. */
export function vatPeriodOf(date: string, kind: VatPeriodKind): VatPeriod {
  const d = parseIso(date);
  return vatPeriod(kind, d.getUTCFullYear(), Math.floor(d.getUTCMonth() / (12 / periodsPerYear(kind))) + 1);
}

export function vatPeriodsOfYear(year: number, kind: VatPeriodKind): VatPeriod[] {
  return Array.from({ length: periodsPerYear(kind) }, (_, i) => vatPeriod(kind, year, i + 1));
}

/** The period of a stored return, from its first and last day; null when it is not a whole month or quarter. */
export function vatPeriodFromRange(start: string, end: string): VatPeriod | null {
  for (const kind of ['quarter', 'month'] as const) {
    const p = vatPeriodOf(start, kind);
    if (p.start === start && p.end === end) return p;
  }
  return null;
}

export function previousVatPeriod(p: VatPeriod): VatPeriod {
  return vatPeriodOf(shiftDate(p.start, -1), p.kind);
}

const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

/** "kwartaal 2 2026" or "mei 2026". */
export function vatPeriodLabel(p: Pick<VatPeriod, 'kind' | 'year' | 'number'>): string {
  return p.kind === 'quarter' ? `kwartaal ${p.number} ${p.year}` : `${MONTHS[p.number - 1]} ${p.year}`;
}

/** The label without its year, for a list that already names the year. */
export function vatPeriodName(p: Pick<VatPeriod, 'kind' | 'number'>): string {
  return p.kind === 'quarter' ? `kwartaal ${p.number}` : MONTHS[p.number - 1]!;
}

/** "2026-Q2" or "2026-05", as typed on the command line and shown in lists. */
export function vatPeriodCode(p: Pick<VatPeriod, 'kind' | 'year' | 'number'>): string {
  return p.kind === 'quarter' ? `${p.year}-Q${p.number}` : `${p.year}-${pad(p.number)}`;
}

export function parseVatPeriodCode(code: string): VatPeriod | null {
  const m = /^(\d{4})-(?:Q([1-4])|(0[1-9]|1[0-2]))$/i.exec(code.trim());
  if (!m) return null;
  return m[2] ? vatPeriod('quarter', Number(m[1]), Number(m[2])) : vatPeriod('month', Number(m[1]), Number(m[3]));
}

// ===== Deadlines =====

function easterSunday(year: number): string {
  // Anonymous Gregorian algorithm.
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${pad(year, 4)}-${pad(Math.floor(n / 31))}-${pad((n % 31) + 1)}`;
}

/** Saturday, Sunday or a Belgian public holiday. */
export function isNonWorkingDay(date: string): boolean {
  const day = parseIso(date).getUTCDay();
  if (day === 0 || day === 6) return true;
  const year = Number(date.slice(0, 4));
  if (['01-01', '05-01', '07-21', '08-15', '11-01', '11-11', '12-25'].includes(date.slice(5))) return true;
  const easter = easterSunday(year);
  return [1, 39, 50].some((n) => shiftDate(easter, n) === date);
}

/** Deadlines the tax administration moved for one period. */
const MOVED_DEADLINES: Readonly<Record<string, string>> = { '2026-Q1': '2026-04-27' };

/**
 * Last day to file the VAT return and the intra-Community listing (BE5). Quarterly: the 25th of the
 * month after the quarter, also when that is a weekend. Monthly: the 20th, moved to the next working day.
 */
export function belgianVatReturnDueDate(p: VatPeriod): string {
  const moved = MOVED_DEADLINES[vatPeriodCode(p)];
  if (moved) return moved;
  const next = shiftDate(p.end, 1);
  if (p.kind === 'quarter') return `${next.slice(0, 8)}25`;
  let due = `${next.slice(0, 8)}20`;
  while (isNonWorkingDay(due)) due = shiftDate(due, 1);
  return due;
}

// ===== Periods of a year =====

/**
 * The periods of `year` as the business filed or will file them: closed periods keep the length they
 * were closed with, the rest follows the current setting.
 */
export function vatPeriodsWithClosed(year: number, kind: VatPeriodKind, closed: readonly { start: string; end: string }[]): VatPeriod[] {
  const kept = closed.map((c) => vatPeriodFromRange(c.start, c.end)).filter((p): p is VatPeriod => p !== null && p.year === year);
  const rest = vatPeriodsOfYear(year, kind).filter((p) => !kept.some((k) => k.start <= p.end && p.start <= k.end));
  return [...kept, ...rest].sort((a, b) => (a.start < b.start ? -1 : 1));
}

/** The periods that need a VAT closing before the year can be closed: from the start of the bookkeeping. */
export function vatPeriodsToClose(periods: readonly VatPeriod[], bookkeepingStartDate: string | null): VatPeriod[] {
  return bookkeepingStartDate ? periods.filter((p) => p.end >= bookkeepingStartDate) : [...periods];
}

/**
 * Whether the business can switch between monthly and quarterly returns after the last closed period:
 * to a quarter only when that period ended a quarter, otherwise a part of a quarter would be left over.
 */
export function canSwitchVatPeriod(to: VatPeriodKind, lastClosedEnd: string | null): boolean {
  return to === 'month' || lastClosedEnd === null || vatPeriodOf(lastClosedEnd, 'quarter').end === lastClosedEnd;
}
