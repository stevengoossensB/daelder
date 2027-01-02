import { quartersToClose, shiftDate } from './vat-closing';

/**
 * Whether a VAT quarter is closed in Daelder, by the previous package or not at all (B258). Closing a
 * quarter, closing a year and the period status all go by this rule.
 */

/** The `format` of a start with an opening balance: it has no history, so its year lies before the start. */
const OPENING_BALANCE = 'opening_balance';

export interface QuarterBooks {
  /** The VAT locks and full locks that count. */
  locks: readonly { startDate: string; endDate: string }[];
  /** The imported periods: of an auditfile, or the year before an opening balance. */
  imports: readonly { from: string; to: string; format: string }[];
  /** The start of the bookkeeping: the earliest of the setting and the first entry. */
  start: string | null;
  /** The day from which Daelder has the VAT: the setting for the start, or an earlier entry of its own with VAT. Null without that setting. */
  vatStart: string | null;
}

/**
 * - `open`: it is closed here, once it is over and nothing holds it up.
 * - `closed`: its return is closed here, or its year is.
 * - `imported`: the auditfile holds its last day, so its return was filed with the previous package.
 * - `before_start`: it ended before the start of the bookkeeping.
 */
export const QUARTER_STATES = ['open', 'closed', 'imported', 'before_start'] as const;
export type QuarterState = (typeof QUARTER_STATES)[number];

export type Range = { start: string; end: string };
/** The imports that have history of their own. */
export const auditfiles = (books: Pick<QuarterBooks, 'imports'>) => books.imports.filter((i) => i.format !== OPENING_BALANCE);

export function quarterState({ start, end }: Range, books: QuarterBooks): QuarterState {
  if (auditfiles(books).some((i) => i.from <= end && end <= i.to)) return 'imported';
  if (books.locks.some((l) => [start, end].some((d) => l.startDate <= d && d <= l.endDate))) return 'closed';
  if (books.start !== null && end < books.start) return 'before_start';
  return 'open';
}

/** Whether an auditfile holds a part of the year and not all of it: such a year closes here and cannot be reopened afterwards. */
export function isPartlyImportedYear(year: number, books: Pick<QuarterBooks, 'imports'>): boolean {
  const [start, end] = [`${year}-01-01`, `${year}-12-31`];
  return auditfiles(books).some((i) => i.from <= end && i.to >= start && !(i.from <= start && end <= i.to));
}

/** The quarters that have to be closed before the year can be: the ones that are still open. */
export function openQuarters(year: number, books: QuarterBooks): ReturnType<typeof quartersToClose> {
  return quartersToClose(year, books.start).filter((q) => quarterState(q, books) === 'open');
}

/** The first day that takes entries after an import or an opening balance; null without either. */
export function bookableFrom(imports: QuarterBooks['imports']): string | null {
  const last = imports.map((i) => i.to).sort().at(-1);
  return last ? shiftDate(last, 1) : null;
}
