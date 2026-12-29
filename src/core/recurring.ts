/** The dates of recurring invoices (BE74). Dates are ISO yyyy-mm-dd strings. */

export interface Schedule {
  /** The first period without a draft. */
  nextDate: string;
  intervalMonths: number;
  /** The day of the month that was chosen; a shorter month uses its last day. */
  day: number;
  /** The last day on which a period can start. */
  endDate: string | null;
}

/** So many months later, on the chosen day or the last day of a shorter month. */
export function nextPeriod(date: string, intervalMonths: number, day: number): string {
  const [y, m] = date.split('-').map(Number) as [number, number];
  const month = m - 1 + intervalMonths;
  const last = new Date(Date.UTC(y, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, month, Math.min(day, last))).toISOString().slice(0, 10);
}

/** The periods that have started by `on`, at most `max` at a time, and the date after them. */
export function duePeriods(s: Schedule, on: string, max = 12): { due: string[]; next: string } {
  const due: string[] = [];
  let next = s.nextDate;
  while (due.length < max && next <= on && (s.endDate === null || next <= s.endDate)) {
    due.push(next);
    next = nextPeriod(next, s.intervalMonths, s.day);
  }
  return { due, next };
}

/** The first period on or after `on`: what fell in a break is not invoiced afterwards. */
export function resumeOn(s: Pick<Schedule, 'nextDate' | 'intervalMonths' | 'day'>, on: string): string {
  let next = s.nextDate;
  while (next < on) next = nextPeriod(next, s.intervalMonths, s.day);
  return next;
}
