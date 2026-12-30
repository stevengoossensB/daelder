import { type JournalLineDraft, assertValidJournalLines } from '../journal';
import { type Cents, divRoundHalfAwayFromZero, parseEuro } from '../money';

/**
 * Loans with their repayment schedule (docs/beslissingen-belgie.md BE94). Pure functions: the schedule, what a repayment
 * books, and what the end of the year needs. A rate is in thousandths of a percent: 3125 is 3,125%.
 */

export const LOAN_METHODS = ['equal_instalments', 'equal_capital', 'at_end', 'own'] as const;
export type LoanMethod = (typeof LOAN_METHODS)[number];
export const PERIOD_MONTHS = [1, 3, 6, 12] as const;

export type LoanErrorCode = 'invalid_plan' | 'invalid_payment' | 'schedule_line' | 'schedule_order' | 'schedule_total';
export class LoanError extends Error {
  constructor(public readonly code: LoanErrorCode, message?: string) {
    super(message ?? code);
  }
}

export interface Instalment {
  dueOn: string;
  principalCents: Cents;
  interestCents: Cents;
}

export interface LoanPlan {
  principalCents: Cents;
  rateMilli: number;
  method: Exclude<LoanMethod, 'own'>;
  count: number;
  monthsPer: number;
  firstDueOn: string;
}

/** The same day some months later; the last day of the month when that day does not exist. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + months, 0));
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(d, last.getUTCDate()))).toISOString().slice(0, 10);
}

/** Enough digits that a term of 600 instalments still rounds to the right cent. */
const SCALE = 10n ** 40n;

/** Each instalment covers one period at a twelfth of the yearly rate per month. The last one repays what is left. */
export function loanInstalments(p: LoanPlan): Instalment[] {
  const whole = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
  if (!whole(p.principalCents, 1, 1e13) || !whole(p.rateMilli, 0, 100_000) || !whole(p.count, 1, 600) || !whole(p.monthsPer, 1, 12)) throw new LoanError('invalid_plan');
  const rate = BigInt(p.rateMilli) * BigInt(p.monthsPer);
  const base = 1_200_000n;
  const interestOn = (balance: Cents): Cents => Number(divRoundHalfAwayFromZero(BigInt(balance) * rate, base));
  let payment = 0;
  if (p.method === 'equal_instalments' && p.rateMilli > 0) {
    // P * i * q / (q - 1), with q = (1 + i) to the power of the number of instalments.
    let q = SCALE;
    for (let n = 0; n < p.count; n++) q = (q * (base + rate)) / base;
    payment = Number(divRoundHalfAwayFromZero(BigInt(p.principalCents) * rate * q, base * (q - SCALE)));
  }
  const capital = Math.floor(p.principalCents / p.count);
  let balance = p.principalCents;
  return Array.from({ length: p.count }, (_, i) => {
    const interestCents = interestOn(balance);
    const planned = p.method === 'at_end' ? 0 : payment > 0 ? payment - interestCents : capital;
    const principalCents = i === p.count - 1 ? balance : Math.min(Math.max(planned, 0), balance);
    balance -= principalCents;
    return { dueOn: addMonths(p.firstDueOn, i * p.monthsPer), principalCents, interestCents };
  });
}

/** Lines of the bank's schedule: date, capital, interest, with a tab or a semicolon between them. A heading is skipped. */
export function parseSchedule(text: string): Instalment[] {
  const lines = text.split(/\r?\n/).map((l, i) => ({ cells: l.split(/[;\t]/).map((c) => c.trim()), n: i + 1 })).filter((l) => l.cells.some(Boolean));
  if (lines[0] && !/\d/.test(lines[0].cells.join(''))) lines.shift();
  return lines.map(({ cells, n }) => {
    const bad = () => new LoanError('schedule_line', `Regel ${n}: vul een datum, het kapitaal en de rente in, bijvoorbeeld 31/01/2026;1.000,00;45,50.`);
    if (cells.length !== 3) throw bad();
    const m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(cells[0]!);
    const dueOn = m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : cells[0]!;
    const date = new Date(`${dueOn}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dueOn) throw bad();
    try {
      return { dueOn, principalCents: parseEuro(cells[1]!), interestCents: parseEuro(cells[2]!) };
    } catch {
      throw bad();
    }
  });
}

/** A schedule that was not calculated here: in order of date, and the capital is the whole loan. */
export function takeOwnSchedule(instalments: readonly Instalment[], principalCents: Cents): Instalment[] {
  const wrong = instalments.length === 0 || instalments.length > 600 || instalments.some((x, i) => x.principalCents < 0 || x.interestCents < 0 || (i > 0 && x.dueOn <= instalments[i - 1]!.dueOn));
  if (wrong) throw new LoanError('schedule_order');
  if (instalments.reduce((n, x) => n + x.principalCents, 0) !== principalCents) throw new LoanError('schedule_total');
  return [...instalments];
}

/** Every schedule holds until the next one starts. Expects them in order of date. */
export function effectiveInstalments<T extends { dueOn: string }>(schedules: readonly { fromOn: string; instalments: readonly T[] }[]): T[] {
  return schedules.flatMap((s, i) => s.instalments.filter((x) => i === schedules.length - 1 || x.dueOn < schedules[i + 1]!.fromOn));
}

export interface LoanYearEnd {
  /** Capital that is not repaid yet, by the schedule. */
  remainingCents: Cents;
  /** Of which due within a year, with what is late. */
  withinYearCents: Cents;
  overFiveYearsCents: Cents;
  /** To move to the account for what falls due within the year; negative is back. */
  reclassCents: Cents;
  /** Interest of this year that is paid with the next instalment. */
  interestCents: Cents;
}

const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** `paid` and `shortCents` are as they were on 31 December. */
export function loanAtYearEnd(input: { year: number; startOn: string; instalments: readonly (Instalment & { paid: boolean })[]; shortCents: Cents }): LoanYearEnd {
  const { year, instalments } = input;
  const end = `${year}-12-31`;
  const open = instalments.filter((x) => !x.paid);
  const sum = (xs: readonly Instalment[]) => xs.reduce((n, x) => n + x.principalCents, 0);
  const withinYearCents = sum(open.filter((x) => x.dueOn <= `${year + 1}-12-31`));
  const next = instalments.find((x) => x.dueOn > end);
  const previous = instalments.filter((x) => x.dueOn <= end).at(-1)?.dueOn ?? input.startOn;
  const interestCents = next && !next.paid && previous < end ? Number(divRoundHalfAwayFromZero(BigInt(next.interestCents) * BigInt(days(previous, end)), BigInt(days(previous, next.dueOn)))) : 0;
  return { remainingCents: sum(open), withinYearCents, overFiveYearsCents: sum(open.filter((x) => x.dueOn > `${year + 5}-12-31`)), reclassCents: withinYearCents - input.shortCents, interestCents };
}

/** A repayment first takes what was moved to the account for this year. */
export function splitPrincipal(principalCents: Cents, shortBalanceCents: Cents): { shortCents: Cents; longCents: Cents } {
  const shortCents = Math.min(principalCents, Math.max(shortBalanceCents, 0));
  return { shortCents, longCents: principalCents - shortCents };
}

export function loanPaymentLines(input: { amountCents: Cents; interestCents: Cents; shortBalanceCents: Cents; accounts: { bank: string; long: string; short: string; interest: string } }): JournalLineDraft[] {
  const { amountCents, interestCents, accounts } = input;
  if (amountCents >= 0 || !Number.isSafeInteger(interestCents) || interestCents < 0 || interestCents > 0 - amountCents) throw new LoanError('invalid_payment');
  const { shortCents, longCents } = splitPrincipal(0 - amountCents - interestCents, input.shortBalanceCents);
  const lines = [
    { accountId: accounts.bank, amountCents },
    { accountId: accounts.short, amountCents: shortCents },
    { accountId: accounts.long, amountCents: longCents },
    { accountId: accounts.interest, amountCents: interestCents },
  ].filter((l) => l.amountCents !== 0);
  assertValidJournalLines(lines);
  return lines;
}
