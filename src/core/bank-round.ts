import { longDate } from './bank-guides';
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

type DayTotals = readonly { date: string; cents: Cents }[];

interface Walk {
  check: BalanceCheck;
  /** The first day of the oldest file. */
  firstDay: string;
  /** The last day up to which the stored transactions are proven by a balance of a file. */
  connectedThrough: string;
  /** The balance at the end of a day, from the oldest file and the stored transactions. */
  balanceAt: (date: string) => Cents;
}

/** Goes through the files from old to new (see `checkBalance`); null without a file with balances. */
function walk(imports: readonly RoundImport[], days: DayTotals): Walk | null {
  const files = imports
    .flatMap(({ openingBalanceCents: opening, closingBalanceCents: closing, ...i }) => (opening === null || closing === null ? [] : [{ ...i, opening, closing }]))
    .sort((a, b) => (a.periodStart < b.periodStart ? -1 : a.periodStart > b.periodStart ? 1 : a.periodEnd < b.periodEnd ? -1 : a.periodEnd > b.periodEnd ? 1 : 0));
  if (files.length === 0) return null;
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

  const done = (check: BalanceCheck, connectedThrough: string): Walk => ({ check, firstDay: first.periodStart, connectedThrough, balanceAt: (date) => before(addDays(date, 1)) });

  let known = first;
  // The last day up to which a balance of a file was equal to the stored transactions. A file that goes on is let
  // through without that, so the first day of the file that is `known` is not enough: what is wrong can be before it.
  let proven = addDays(first.periodStart, -1);
  for (const f of files) {
    const difference = f.opening - before(f.periodStart);
    if (difference !== 0 && !goesOn(f)) {
      const short = f.periodStart > known.periodEnd ? shortAt(known.periodEnd) : 0;
      if (short !== 0) return done({ status: 'mismatch', from: addDays(proven, 1), to: known.periodEnd, differenceCents: short }, proven);
      // Missing in between, or, when this file starts inside an earlier one, before this file in that one.
      const between = f.periodStart > known.periodEnd;
      return done(
        { status: 'mismatch', from: between ? known.periodEnd : addDays(proven, 1), to: between ? addDays(f.periodStart, -1) : f.periodStart, differenceCents: difference },
        between ? known.periodEnd : proven,
      );
    }
    if (difference === 0 && addDays(f.periodStart, -1) > proven) proven = addDays(f.periodStart, -1);
    if (f.periodEnd >= known.periodEnd) known = f;
  }
  const short = shortAt(known.periodEnd);
  if (short !== 0) return done({ status: 'mismatch', from: addDays(proven, 1), to: known.periodEnd, differenceCents: short }, proven);
  return done({ status: 'ok', date: known.periodEnd, balanceCents: before(addDays(known.periodEnd, 1)) }, known.periodEnd);
}

/**
 * Whether everything that is stored connects with the balances of all files (B220): the opening balance of the
 * oldest file plus the stored transactions must give the opening balance of every later file, and the closing
 * balance of the last one. Of several statements of one day, one may also open where another one ends. The first
 * file that does not fit shows where something is missing. `days` has the total of the stored transactions per day.
 */
export function checkBalance(imports: readonly RoundImport[], days: DayTotals): BalanceCheck {
  return walk(imports, days)?.check ?? { status: 'unknown' };
}

const balanceOn = (w: Walk | null, date: string): Cents | null => (w && date >= addDays(w.firstDay, -1) && date <= w.connectedThrough ? w.balanceAt(date) : null);

/**
 * The balance according to the bank at the end of a day (B230). Null when that is not known: no file with a balance,
 * the files do not connect up to that day, or the day is not in them. The day before the first file is: it opens with it.
 */
export function bankBalanceOn(imports: readonly RoundImport[], days: DayTotals, date: string): Cents | null {
  return balanceOn(walk(imports, days), date);
}

export interface LedgerComparison {
  date: string;
  /** Null when it is not known; then there is no difference either. */
  bankCents: Cents | null;
  ledgerCents: Cents;
  /** Stored transactions that are not booked yet: not in the ledger, and no difference. */
  unbookedCents: Cents;
  /** What the bank has more than the ledger and the unbooked transactions together. */
  differenceCents: Cents | null;
  /** Only with a difference: whether it was already there on `firstDay`, or arose after it. */
  since: 'start' | 'later' | null;
  /** The first day that can be compared: that of the oldest file, or of the opening balance when that is later. */
  firstDay: string | null;
}

/**
 * The balance of the bank against that of its ledger account at the end of `date` (B230). `startedOn` is the first
 * day after the opening balance or the auditfile: transactions from before it are in there, and can never be booked.
 */
export function compareWithLedger(input: {
  imports: readonly RoundImport[];
  days: readonly { date: string; cents: Cents; unbookedCents: Cents }[];
  ledger: DayTotals;
  date: string;
  startedOn: string | null;
}): LedgerComparison {
  const { imports, days, ledger, date, startedOn } = input;
  const files = walk(imports, days);
  const on = (day: string) => {
    const bankCents = balanceOn(files, day);
    const ledgerCents = ledger.reduce((sum, l) => (l.date <= day ? sum + l.cents : sum), 0);
    const unbookedCents = days.reduce((sum, d) => (d.date <= day && (startedOn === null || d.date >= startedOn) ? sum + d.unbookedCents : sum), 0);
    return { bankCents, ledgerCents, unbookedCents, differenceCents: bankCents === null ? null : bankCents - ledgerCents - unbookedCents };
  };
  const result = { date, ...on(date) };
  if (!files || !result.differenceCents) return { ...result, since: null, firstDay: null };
  const start = startedOn !== null && startedOn > files.firstDay ? startedOn : files.firstDay;
  const firstDay = start < date ? start : date;
  return { ...result, since: on(firstDay).differenceCents === 0 ? 'later' : 'start', firstDay };
}

/** What to do about a difference. `startedOn` as in `compareWithLedger`: with an opening balance or auditfile no other one can come (B198). */
export function ledgerAdvice({ since, firstDay, startedOn }: { since: 'start' | 'later'; firstDay: string; startedOn: string | null }): string {
  const day = longDate(firstDay);
  if (since === 'later') return `Op ${day} klopte het nog. Kijk of er daarna een transactie dubbel in staat.`;
  const already = `Het verschil was er op ${day} al`;
  if (startedOn === null) return `${already}: het beginsaldo ontbreekt, of transacties van daarvoor zijn niet ingelezen. Vul de beginbalans in bij Instellingen, Boekhouding importeren, of lees de eerdere bankbestanden in.`;
  const fixed = 'Het beginsaldo van een bankrekening kan niet meer worden gewijzigd in de app.';
  return firstDay <= startedOn
    ? `${already}: het beginsaldo in je boekhouding klopt niet. ${fixed}`
    : `${already}: transacties van daarvoor zijn niet ingelezen, of het beginsaldo in je boekhouding klopt niet. Lees eerst de eerdere bankbestanden in. ${fixed}`;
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
