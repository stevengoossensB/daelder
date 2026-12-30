import type { Cents } from './money';
import type { AccountAmount, Period } from './reports';

/** Profit and loss and the balance sheet next to the year before (docs/beslissingen-belgie.md BE96), for both countries. */

const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The same day a year earlier. The last day of a month stays the last day, so February ends where it ends. */
export function dayYearBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const last = lastDay(y - 1, m);
  const day = d === lastDay(y, m) ? last : Math.min(d, last);
  return `${String(y - 1).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export const periodYearBefore = (p: Period): Period => ({ from: `${String(Number(p.from.slice(0, 4)) - 1).padStart(4, '0')}${p.from.endsWith('-02-29') ? '-02-28' : p.from.slice(4)}`, to: dayYearBefore(p.to) });

export interface ComparedAmount extends AccountAmount {
  previousCents: Cents;
  differenceCents: Cents;
}

/** Every account that has an amount in either year, by code. */
export function compareAccounts(now: readonly AccountAmount[], before: readonly AccountAmount[]): ComparedAmount[] {
  const earlier = new Map(before.map((a) => [a.accountId, a]));
  const all = [...now, ...before.filter((a) => !now.some((n) => n.accountId === a.accountId)).map((a) => ({ ...a, amountCents: 0 }))];
  return all
    .map((a) => ({ ...a, previousCents: earlier.get(a.accountId)?.amountCents ?? 0 }))
    .map((a) => ({ ...a, differenceCents: a.amountCents - a.previousCents }))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}
