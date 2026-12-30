import { type Cents, divRoundHalfAwayFromZero } from '../money';

/**
 * Interest between a company and its director on the current account (docs/beslissingen-belgie.md BE93). A debit balance
 * is positive here: the director owes the company. Rates are in hundredths of a percent. Pure functions.
 */

/** Art. 18 § 3, 1 KB/WIB 92: loans without a term, per income year. A year that is not here has no published rate yet. */
const REFERENCE_RATES: Record<number, number> = { 2020: 1020, 2021: 648, 2022: 714, 2023: 543, 2024: 625, 2025: 557 };
/** Art. 55 WIB 92: the MFI rate of November of the year before, plus 2,5%. */
const MARKET_RATES: Record<number, number> = { 2020: 406, 2023: 570, 2024: 802, 2025: 708, 2026: 600 };

export const referenceRateBps = (year: number): number | null => REFERENCE_RATES[year] ?? null;
export const marketRateBps = (year: number): number | null => MARKET_RATES[year] ?? null;
export const WITHHOLDING_BPS = 3000;

/** The rate per month in thousandths of a percent: a twelfth, cut off after three decimals. */
export const monthlyRate = (bps: number): number => Math.floor((bps * 10) / 12);

export interface InterestInput {
  year: number;
  /** The last day that counts; 31 December when left out. */
  until?: string;
  openingCents: Cents;
  movements: readonly { date: string; cents: Cents }[];
  debitRateBps: number | null;
  creditRateBps: number | null;
  /** Taxed reserves at the start plus paid-up capital at the end of the year; null when it is not known. */
  limitCents: Cents | null;
}

export interface BalancePeriod {
  from: string;
  to: string;
  days: number;
  balanceCents: Cents;
}

export interface InterestResult {
  periods: BalancePeriod[];
  debitDays: number;
  creditDays: number;
  endCents: Cents;
  debitInterestCents: Cents | null;
  creditInterestCents: Cents | null;
  /** By the monthly method, less the interest that is charged; null without a published rate or a chosen rate. */
  benefitCents: Cents | null;
  /** The part of the credit interest that counts as a dividend; null when it cannot be said. */
  dividendPartCents: Cents | null;
}

const DAY = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const dateOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/** The balance at the end of each day, as periods in which it does not change. */
function balancePeriods(year: number, until: string, openingCents: Cents, movements: InterestInput['movements']): BalancePeriod[] {
  const perDay = new Map<number, Cents>();
  for (const m of movements) if (m.date <= until) perDay.set(dayNumber(m.date), (perDay.get(dayNumber(m.date)) ?? 0) + m.cents);
  const out: BalancePeriod[] = [];
  let balance = openingCents;
  let from = dayNumber(`${year}-01-01`);
  const push = (end: number) => end >= from && out.push({ from: dateOf(from), to: dateOf(end), days: end - from + 1, balanceCents: balance });
  for (const [day, cents] of [...perDay].filter(([, c]) => c !== 0).sort(([a], [b]) => a - b)) {
    push(day - 1);
    balance += cents;
    from = day;
  }
  push(dayNumber(until));
  return out;
}

export function currentAccountInterest(input: InterestInput): InterestResult {
  const { year, openingCents, debitRateBps, creditRateBps } = input;
  const until = input.until ?? `${year}-12-31`;
  const periods = balancePeriods(year, until, openingCents, input.movements);
  const daysInYear = dayNumber(`${year + 1}-01-01`) - dayNumber(`${year}-01-01`);
  /** The balance of a period on one side, times its days, at a rate; rounded once for the whole year. */
  const interest = (amount: (balance: Cents) => Cents, bps: number): Cents =>
    Number(divRoundHalfAwayFromZero(periods.reduce((n, p) => n + BigInt(amount(p.balanceCents)) * BigInt(p.days), 0n) * BigInt(bps), 10_000n * BigInt(daysInYear)));
  const debit = (b: Cents) => Math.max(b, 0);
  const credit = (b: Cents) => Math.max(0 - b, 0);
  const debitInterestCents = debitRateBps === null ? null : interest(debit, debitRateBps);
  const creditInterestCents = creditRateBps === null ? null : interest(credit, creditRateBps);

  const reference = referenceRateBps(year);
  let benefitCents: Cents | null = null;
  if (reference !== null && debitInterestCents !== null) {
    const balanceOn = (date: string) => periods.find((p) => p.from <= date && date <= p.to)?.balanceCents ?? 0;
    let twice = 0n;
    for (let month = 0; month < 12; month++) {
      const first = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
      if (end <= until) twice += BigInt(debit(balanceOn(first)) + debit(balanceOn(end)));
    }
    benefitCents = Math.max(0, Number(divRoundHalfAwayFromZero(twice * BigInt(monthlyRate(reference)), 200_000n)) - debitInterestCents);
  }

  const market = marketRateBps(year);
  let dividendPartCents: Cents | null = null;
  if (creditInterestCents === 0) dividendPartCents = 0;
  else if (creditInterestCents !== null && creditRateBps !== null && market !== null) {
    const limit = input.limitCents === null ? Number.MAX_SAFE_INTEGER : Math.max(input.limitCents, 0);
    dividendPartCents = creditInterestCents - interest((b) => Math.min(credit(b), limit), Math.min(creditRateBps, market));
  }
  const days = (side: (b: Cents) => Cents) => periods.reduce((n, p) => n + (side(p.balanceCents) > 0 ? p.days : 0), 0);
  return { periods, debitDays: days(debit), creditDays: days(credit), endCents: periods.at(-1)?.balanceCents ?? openingCents, debitInterestCents, creditInterestCents, benefitCents, dividendPartCents };
}

export const withholdingCents = (creditInterestCents: Cents): Cents => Number(divRoundHalfAwayFromZero(BigInt(creditInterestCents) * BigInt(WITHHOLDING_BPS), 10_000n));

export interface InterestLine {
  account: 'current' | 'income' | 'cost' | 'withholding';
  cents: Cents;
  description: string;
}

/** The entry of 31 December. The company withholds the tax, so the director gets the net interest. */
export function interestEntry(debitInterestCents: Cents, creditInterestCents: Cents): InterestLine[] {
  const tax = withholdingCents(creditInterestCents);
  const lines: InterestLine[] = [
    { account: 'current', cents: debitInterestCents, description: 'Debetrente' },
    { account: 'income', cents: 0 - debitInterestCents, description: 'Debetrente' },
    { account: 'cost', cents: creditInterestCents, description: 'Creditrente, bruto' },
    { account: 'withholding', cents: 0 - tax, description: 'Roerende voorheffing 30%' },
    { account: 'current', cents: tax - creditInterestCents, description: 'Creditrente, netto' },
  ];
  return lines.filter((l) => l.cents !== 0);
}
