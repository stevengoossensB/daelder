import { type Cents } from './money';
import { quarterOf, quarterPeriod } from './reports';
import { addDays } from './sales-invoice';

/**
 * The round in which a user brings the bank up to date by hand (PLAN.md fase 23): until which day it is, whether the
 * balances of all files connect, and when it is time for the next round.
 */

/** What is kept of an imported file. */
export interface RoundImport {
  periodStart: string;
  periodEnd: string;
  openingBalanceCents: Cents | null;
  closingBalanceCents: Cents | null;
}

export interface ImportedDays {
  periodEnd: string;
  /** The day the file was imported: that day was not over, whatever the file says. */
  importedOn?: string;
  /** Everything in it was from before the start of the bookkeeping: `periodEnd` is then the start date itself. */
  onlyBefore?: boolean;
}

function lastWholeDay({ periodEnd, importedOn, onlyBefore }: ImportedDays): string {
  const end = onlyBefore ? addDays(periodEnd, -1) : periodEnd;
  return importedOn !== undefined && end >= importedOn ? addDays(importedOn, -1) : end;
}

/** The last whole day of the files, or the day the user confirmed when that is later (B219). */
export function updatedThrough(imports: readonly ImportedDays[], confirmedThrough: string | null): string | null {
  return imports.map(lastWholeDay).reduce<string | null>((d, end) => (d === null || end > d ? end : d), confirmedThrough);
}

export type BalanceCheck =
  | { status: 'ok'; date: string; balanceCents: Cents }
  /** `from` and `to`: the period to download again. The difference is what the bank has more than Daelder. */
  | { status: 'mismatch'; from: string; to: string; differenceCents: Cents }
  | { status: 'unknown' };

/**
 * Whether everything that is stored connects with the balances of all files (B220): the opening balance of the
 * oldest file plus the stored transactions must give the opening balance of every later file, and the closing
 * balance of the last one. Of several statements of one day, one may also open where another one ends. The first
 * file that does not fit shows where something is missing. `days` has the total of the stored transactions per day.
 */
export function checkBalance(imports: readonly RoundImport[], days: readonly { date: string; cents: Cents }[]): BalanceCheck {
  const files = imports
    .flatMap(({ openingBalanceCents: opening, closingBalanceCents: closing, ...i }) => (opening === null || closing === null ? [] : [{ ...i, opening, closing }]))
    .sort((a, b) => (a.periodStart < b.periodStart ? -1 : a.periodStart > b.periodStart ? 1 : a.periodEnd < b.periodEnd ? -1 : a.periodEnd > b.periodEnd ? 1 : 0));
  if (files.length === 0) return { status: 'unknown' };
  /** Opens in the middle of its first day, where another statement of that day ends. */
  const goesOn = (f: (typeof files)[number]) => files.some((g) => g !== f && g.periodEnd === f.periodStart && g.closing === f.opening);
  const first = files.find((f) => f.periodStart === files[0]!.periodStart && !goesOn(f)) ?? files[0]!;

  // The balance before the first day, and after each day with transactions since.
  const dates: string[] = [];
  const balances: Cents[] = [first.opening];
  for (const d of [...days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    if (d.date < first.periodStart) continue;
    dates.push(d.date);
    balances.push(balances.at(-1)! + d.cents);
  }
  /** What the balance is by the stored transactions before `date`. */
  const before = (date: string): Cents => {
    let [low, high] = [0, dates.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (dates[middle]! < date) low = middle + 1;
      else high = middle;
    }
    return balances[low]!;
  };

  // Files of the same last day: one of them may have been downloaded before the day was over.
  const shortAt = (end: string) => {
    const stored = before(addDays(end, 1));
    const closings = files.filter((f) => f.periodEnd === end).map((f) => f.closing - stored);
    return closings.includes(0) ? 0 : closings.at(-1)!;
  };

  let known = first;
  for (const f of files) {
    const difference = f.opening - before(f.periodStart);
    if (difference !== 0 && !goesOn(f)) {
      const short = f.periodStart > known.periodEnd ? shortAt(known.periodEnd) : 0;
      if (short !== 0) return { status: 'mismatch', from: known.periodStart, to: known.periodEnd, differenceCents: short };
      // Missing in between, or, when this file starts inside an earlier one, before this file in that one.
      const between = f.periodStart > known.periodEnd;
      return { status: 'mismatch', from: between ? known.periodEnd : known.periodStart, to: between ? addDays(f.periodStart, -1) : f.periodStart, differenceCents: difference };
    }
    if (f.periodEnd >= known.periodEnd) known = f;
  }
  const short = shortAt(known.periodEnd);
  if (short !== 0) return { status: 'mismatch', from: known.periodStart, to: known.periodEnd, differenceCents: short };
  return { status: 'ok', date: known.periodEnd, balanceCents: before(addDays(known.periodEnd, 1)) };
}

// ===== Reminder =====

export const UPDATE_REMINDERS = ['monthly', 'quarterly', 'off'] as const;
export type UpdateReminder = (typeof UPDATE_REMINDERS)[number];

export interface ReminderDue {
  /** The last day of the month or quarter that is not complete. */
  through: string;
  /** The quarter before this one, when that is not complete either: the VAT return needs it. */
  quarter: { year: number; quarter: number } | null;
}

/** Whether it is time for a round: the month (or quarter) before this one is over and not complete. */
export function reminderDue(input: { updatedThrough: string | null; reminder: UpdateReminder; today: string }): ReminderDue | null {
  const { updatedThrough: done, reminder, today } = input;
  if (reminder === 'off' || done === null) return null;
  const current = quarterOf(today);
  const quarterEnd = addDays(quarterPeriod(current.year, current.quarter).from, -1);
  const through = reminder === 'quarterly' ? quarterEnd : addDays(`${today.slice(0, 7)}-01`, -1);
  if (done >= through) return null;
  const { year, quarter } = quarterOf(quarterEnd);
  return { through, quarter: done < quarterEnd ? { year, quarter } : null };
}

/** Lines of a calendar file have at most 75 bytes (RFC 5545, 3.1); a longer one goes on after a space. */
function fold(line: string): string {
  const parts: string[] = [];
  let part = '';
  let bytes = 0;
  for (const char of line) {
    const size = new TextEncoder().encode(char).length;
    if (bytes + size > 74) {
      parts.push(part);
      part = '';
      bytes = 0;
    }
    part += char;
    bytes += size;
  }
  return [...parts, part].join('\r\n ');
}

/** A calendar file with an appointment that repeats on the first day after every month or quarter (B221). */
export function bankRoundCalendar(input: { reminder: Exclude<UpdateReminder, 'off'>; today: string; url: string; uid: string; stamp: Date }): string {
  const { reminder, today, url, uid, stamp } = input;
  const months = reminder === 'monthly' ? 1 : 3;
  const month = Number(today.slice(5, 7)) - 1;
  const start = new Date(Date.UTC(Number(today.slice(0, 4)), month - (month % months) + months, 1)).toISOString().slice(0, 10);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Daelder//Bank bijwerken//NL',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp.toISOString().replace(/[-:]|\.\d{3}/g, '')}`,
    `DTSTART;VALUE=DATE:${start.replaceAll('-', '')}`,
    `RRULE:FREQ=MONTHLY;${months > 1 ? `INTERVAL=${months};` : ''}BYMONTHDAY=1`,
    'SUMMARY:Bank bijwerken in Daelder',
    `URL:${url}`,
    `DESCRIPTION:Download je transacties bij de bank en lees ze in: ${url}`,
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}
