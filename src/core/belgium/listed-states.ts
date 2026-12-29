import type { Cents } from '../money';

/**
 * Payments to listed States, for form 275F (docs/beslissingen-belgie.md BE81). The lists are data with a source and the days
 * they hold. The list of the Global Forum is not here (OE41): the user adds those countries for a year.
 */

/** From this total in a year, payments and higher debts together, the form is due (art. 307, § 1/2 WIB 92). */
export const LISTED_STATES_THRESHOLD_CENTS: Cents = 100_000_00;
/** The first year of which the lists below are complete, and the day they were last compared with their source. */
export const LISTED_STATES_FIRST_YEAR = 2025;
export const LISTED_STATES_CHECKED_ON = '2026-12-29';

export type ListName = 'be' | 'eu';
export interface StateList {
  list: ListName;
  from: string;
  /** Last day; null as long as nothing newer is known. */
  until: string | null;
  source: string;
  countries: readonly string[];
}

export const STATE_LISTS: readonly StateList[] = [
  {
    list: 'be',
    from: '2016-01-01',
    until: null,
    source: 'art. 179 KB/WIB 92, https://fiscosearch.be/collecties/koninklijk-besluit-wib-92/artikel-179',
    // The article names the seven emirates of AE one by one.
    countries: ['AE', 'AI', 'BH', 'BL', 'BM', 'BS', 'FM', 'GG', 'IM', 'JE', 'KY', 'MC', 'ME', 'MH', 'NR', 'PN', 'PW', 'SO', 'TC', 'TM', 'UZ', 'VG', 'VU', 'WF'],
  },
  {
    list: 'eu',
    from: '2025-01-01',
    until: '2026-02-16',
    source: 'https://kpmg.com/xx/en/our-insights/eu-tax/etf-574-update-of-the-eu-list-of-non-cooperative-jurisdictions.html',
    countries: ['AI', 'AS', 'FJ', 'GU', 'PA', 'PW', 'RU', 'TT', 'VI', 'VU', 'WS'],
  },
  {
    list: 'eu',
    from: '2026-02-17',
    until: '2026-10-08',
    source: 'https://kpmg.com/xx/en/our-insights/eu-tax/etf-574-update-of-the-eu-list-of-non-cooperative-jurisdictions.html',
    countries: ['AI', 'AS', 'GU', 'PA', 'PW', 'RU', 'TC', 'VI', 'VN', 'VU'],
  },
  {
    list: 'eu',
    from: '2026-10-09',
    until: null,
    source: 'https://www.consilium.europa.eu/media/qjto30yl/st13854en26.pdf',
    countries: ['AI', 'AS', 'GU', 'PW', 'RU', 'TC', 'VI', 'VU'],
  },
];

/**
 * Countries that commentary on circular 2021/C/112 names as "partially compliant" for the Global Forum at the end of 2021.
 * Ratings change, so this only makes the app ask; it never counts by itself.
 */
export const GLOBAL_FORUM_HINTS: readonly string[] = ['BB', 'BW', 'DM', 'GH', 'KZ', 'LR', 'MF', 'MT', 'PA', 'SC', 'SX', 'TR', 'VU'];

/** A country the user added for a year, with the source that says so. */
export interface AddedState {
  country: string;
  from: string;
  until: string;
  source: string;
}

/** Why a country counts on a day; empty when it is on no list. */
export function listedOn(country: string, date: string, added: readonly AddedState[] = []): string[] {
  const lists = STATE_LISTS.filter((l) => l.countries.includes(country) && l.from <= date && (l.until === null || date <= l.until)).map((l) => l.list as string);
  return added.some((a) => a.country === country && a.from <= date && date <= a.until) ? [...lists, 'added'] : lists;
}

/** Whether a country was listed on any day of a year: for debts, which have no payment day (OE42). */
export function listedInYear(country: string, year: number, added: readonly AddedState[] = []): boolean {
  const [first, last] = [`${year}-01-01`, `${year}-12-31`];
  return STATE_LISTS.some((l) => l.countries.includes(country) && l.from <= last && (l.until === null || l.until >= first)) || added.some((a) => a.country === country && a.from <= last && a.until >= first);
}

export interface PayeeFacts {
  /** What the books suggest: the country of the contact and of the bank account. */
  suggested: readonly string[];
  /** What the user confirmed; null as long as nobody did. */
  confirmed: string | null;
  payments: readonly { date: string; amountCents: Cents }[];
  debtStartCents: Cents;
  debtEndCents: Cents;
}

export interface PayeeResult {
  paidCents: Cents;
  debtIncreaseCents: Cents;
  countingCents: Cents;
  /** Per payment, in the same order: the lists that make it count. */
  lists: string[][];
}

/** What counts for one payee: payments on a day the State is listed, plus the debt that grew in the year. */
export function payeeTotals(p: PayeeFacts, year: number, added: readonly AddedState[] = []): PayeeResult {
  const countries = p.confirmed ? [p.confirmed] : [...new Set(p.suggested)];
  const lists = p.payments.map((x) => [...new Set(countries.flatMap((c) => listedOn(c, x.date, added)))]);
  const paidCents = p.payments.reduce((n, x, i) => n + (lists[i]!.length > 0 ? x.amountCents : 0), 0);
  const debtIncreaseCents = countries.some((c) => listedInYear(c, year, added)) ? Math.max(0, p.debtEndCents - p.debtStartCents) : 0;
  return { paidCents, debtIncreaseCents, countingCents: paidCents + debtIncreaseCents, lists };
}

export type FormState = 'due' | 'check' | 'below';

/** The threshold is for all payees together. Unconfirmed countries can only lead to 'check', never to 'due'. */
export function formState(confirmedCents: Cents, openCents: Cents): FormState {
  if (confirmedCents >= LISTED_STATES_THRESHOLD_CENTS) return 'due';
  return confirmedCents + openCents >= LISTED_STATES_THRESHOLD_CENTS ? 'check' : 'below';
}
