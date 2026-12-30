import { type Cents, sumCents } from './money';
import { nextPeriod } from './recurring';
import { addDays } from './sales-invoice';

/**
 * What the bank balance may do in the coming weeks (docs/beslissingen-belgie.md BE98), for both countries. It adds up what
 * is known: nothing here is a booking or a promise. Dates are ISO yyyy-mm-dd strings.
 */

export const FORECAST_KINDS = ['sales_invoice', 'purchase_document', 'recurring_invoice', 'vat', 'loan', 'expected'] as const;
export type ForecastKind = (typeof FORECAST_KINDS)[number];

export interface KnownItem {
  kind: ForecastKind;
  /** The record it comes from; null for VAT. */
  id: string | null;
  label: string;
  /** Null when nobody said when: then it counts from today. */
  dueOn: string | null;
  /** Positive comes in, negative goes out. */
  amountCents: Cents;
}

export interface ForecastItem extends KnownItem {
  /** The day it counts on: the due date, or today when that has passed or is missing. */
  countsOn: string;
}

export interface ForecastWeek {
  from: string;
  to: string;
  inCents: Cents;
  outCents: Cents;
  closingCents: Cents;
}

export interface Forecast {
  weeks: ForecastWeek[];
  items: ForecastItem[];
  /** The lowest balance at the end of a week, and the first week that has it. */
  lowest: { to: string; cents: Cents };
  /** What falls after the last week. */
  laterCount: number;
}

/** The last day of the last week: the first week is what is left of this one, weeks end on Sunday. */
export function lastForecastDay(on: string, weeks: number): string {
  const weekday = new Date(`${on}T00:00:00Z`).getUTCDay();
  return addDays(on, ((7 - weekday) % 7) + 7 * (weeks - 1));
}

export function forecast(input: { today: string; weeks: number; openingCents: Cents; items: readonly KnownItem[] }): Forecast {
  const last = lastForecastDay(input.today, input.weeks);
  const all = input.items.map((i) => ({ ...i, countsOn: i.dueOn === null || i.dueOn < input.today ? input.today : i.dueOn }));
  const items = all.filter((i) => i.countsOn <= last).sort((a, b) => (a.countsOn === b.countsOn ? b.amountCents - a.amountCents : a.countsOn < b.countsOn ? -1 : 1));
  const weeks: ForecastWeek[] = [];
  let closingCents = input.openingCents;
  for (let n = 1; n <= input.weeks; n++) {
    const to = lastForecastDay(input.today, n);
    const from = n === 1 ? input.today : addDays(to, -6);
    const own = items.filter((i) => i.countsOn >= from && i.countsOn <= to).map((i) => i.amountCents);
    const inCents = sumCents(own.filter((c) => c > 0));
    const outCents = sumCents(own.filter((c) => c < 0));
    closingCents += inCents + outCents;
    weeks.push({ from, to, inCents, outCents, closingCents });
  }
  const lowest = weeks.reduce((a, w) => (w.closingCents < a.closingCents ? w : a));
  return { weeks, items, lowest: { to: lowest.to, cents: lowest.closingCents }, laterCount: all.length - items.length };
}

export interface ExpectedSchedule {
  firstOn: string;
  /** Null for once. */
  intervalMonths: number | null;
  endOn: string | null;
}

/** The days of an expected amount from `from` up to and including `to`. A day that has passed no longer counts. */
export function expectedDates(s: ExpectedSchedule, from: string, to: string): string[] {
  const day = Number(s.firstOn.slice(8));
  const until = s.endOn !== null && s.endOn < to ? s.endOn : to;
  const out: string[] = [];
  for (let d = s.firstOn; d <= until; d = nextPeriod(d, s.intervalMonths, day)) {
    if (d >= from) out.push(d);
    if (s.intervalMonths === null) break;
  }
  return out;
}
