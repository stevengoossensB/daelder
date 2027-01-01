import { type JournalLineDraft, assertValidJournalLines, mergeLines } from './journal';
import { type AccountType } from './ledger-chart';
import { DEFAULT_LEGAL_FORM, closesAtYearEnd, legalFormProfile } from './legal-form-profiles';
import { type Cents, assertCents, sumCents } from './money';
import { RUBRICS, type Rubric, type VatComponent, type VatTag } from './vat';
import { type RubricTotals, sumByRubric } from './vat-report';

/**
 * Closing a VAT quarter and a fiscal year (PLAN.md 5.6, 7; B9, B30, B32). Pure functions: the
 * services gather the journal lines and store the result.
 */

export class VatClosingError extends Error {
  constructor(
    public readonly code: 'vat_accounts_mismatch' | 'prior_amount_mismatch',
    message: string,
  ) {
    super(message);
  }
}

// ===== Rounding (B9, B30) =====

export type RoundingDirection = 'down' | 'up';

/**
 * Rounds cents to whole euros. "down" is towards minus infinity and "up" towards plus infinity, also
 * for negative amounts, so that the direction keeps working in our favour when a rubric is negative.
 */
export function roundEuro(cents: Cents, direction: RoundingDirection): Cents {
  assertCents(cents);
  const c = BigInt(cents);
  let q = c / 100n; // truncates towards zero
  if (c % 100n !== 0n) {
    if (direction === 'down' && c < 0n) q -= 1n;
    if (direction === 'up' && c > 0n) q += 1n;
  }
  const n = Number(q * 100n);
  return n === 0 ? 0 : n;
}

export interface VatReturnAmounts {
  baseCents: Cents;
  vatCents: Cents;
}

export interface VatReturn {
  rubrics: Record<Rubric, { exact: VatReturnAmounts; rounded: VatReturnAmounts }>;
  /** 5a: VAT due. The rounded value is the sum of the rounded rubrics, as on the form. */
  due5a: { exactCents: Cents; roundedCents: Cents };
  /** 5b: input VAT. */
  input5b: { exactCents: Cents; roundedCents: Cents };
  /** 5a minus 5b: positive is payable, negative is a refund. */
  total: { exactCents: Cents; roundedCents: Cents };
}

const DUE_RUBRICS: readonly Rubric[] = ['1a', '1b', '1c', '1d', '2a', '4a', '4b'];

/**
 * B9: every amount on whole euros, in our favour. Revenue (bases) and VAT due round down, input VAT
 * (5b) rounds up. 5a and the total follow from the rounded rubrics.
 */
export function roundVatReturn(totals: RubricTotals): VatReturn {
  const rubrics = {} as VatReturn['rubrics'];
  for (const r of RUBRICS) {
    const exact = totals.rubrics[r];
    const vatDirection: RoundingDirection = r === '5b' ? 'up' : 'down';
    rubrics[r] = { exact: { ...exact }, rounded: { baseCents: roundEuro(exact.baseCents, 'down'), vatCents: roundEuro(exact.vatCents, vatDirection) } };
  }
  const sum = (values: Cents[]) => {
    const n = Number(values.reduce((a, v) => a + BigInt(v), 0n));
    return n === 0 ? 0 : n;
  };
  const due5a = { exactCents: totals.due5aCents, roundedCents: sum(DUE_RUBRICS.map((r) => rubrics[r].rounded.vatCents)) };
  const input5b = { exactCents: totals.input5bCents, roundedCents: rubrics['5b'].rounded.vatCents };
  return {
    rubrics,
    due5a,
    input5b,
    total: { exactCents: sum([due5a.exactCents, -input5b.exactCents]), roundedCents: sum([due5a.roundedCents, -input5b.roundedCents]) },
  };
}

// ===== VAT closing entry =====

export interface VatClosingLineInput {
  amountCents: Cents;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
  /** The system role of the line's account, as far as it matters here. */
  account: 'vat_payable' | 'vat_receivable' | 'other';
}

export interface VatClosingAccounts {
  vatPayable: string;
  vatReceivable: string;
  vatSettlement: string;
  vatRounding: string;
}

export interface VatClosing {
  vatReturn: VatReturn;
  /** The rounded amount to pay (negative: to receive); what goes to Btw-afdracht. */
  payableCents: Cents;
  /** Rounded minus exact total: the amount booked on Afrondingsverschillen (never positive, B9). */
  roundingCents: Cents;
  /** The closing entry; empty when there is nothing to close. */
  lines: JournalLineDraft[];
  /** Exact, per rubric: what the quarter itself and what the corrections add. Only when `corrections` was given. */
  parts?: Record<Rubric, { quarter: VatReturnAmounts; corrections: VatReturnAmounts }>;
}

/** The totals per rubric; refused when the VAT accounts hold something else than the VAT of the rubrics. */
function totalsOnVatAccounts(lines: readonly VatClosingLineInput[]): RubricTotals {
  const totals = sumByRubric(lines);
  let payableBalance = 0n;
  let receivableBalance = 0n;
  for (const l of lines) {
    assertCents(l.amountCents);
    if (l.account === 'vat_payable') payableBalance += BigInt(l.amountCents);
    if (l.account === 'vat_receivable') receivableBalance += BigInt(l.amountCents);
  }
  const due = BigInt(totals.due5aCents);
  const deductible = BigInt(totals.input5bCents);
  if (payableBalance !== -due || receivableBalance !== deductible) {
    throw new VatClosingError(
      'vat_accounts_mismatch',
      `The VAT accounts do not match the VAT return: payable ${-payableBalance} vs 5a ${due}, receivable ${receivableBalance} vs 5b ${deductible}`,
    );
  }
  return totals;
}

/** 3b of a correction belongs to the quarter that was wrong, never to a later return (B253). */
const withoutRubric3b = (lines: readonly VatClosingLineInput[]) => lines.filter((l) => l.vatRubric !== '3b');

/** Clears the VAT accounts, puts `payableCents` on Btw-afdracht and what is left on the rounding account. */
function settlementEntry(totals: Pick<RubricTotals, 'due5aCents' | 'input5bCents'>, payableCents: Cents, a: VatClosingAccounts, label: string): Pick<VatClosing, 'roundingCents' | 'lines'> {
  const due = BigInt(totals.due5aCents);
  const deductible = BigInt(totals.input5bCents);
  const roundingCents = Number(BigInt(payableCents) - (due - deductible));
  const lines = mergeLines([
    { accountId: a.vatPayable, amountCents: Number(due), description: `${label}: te betalen btw` },
    { accountId: a.vatReceivable, amountCents: Number(-deductible), description: `${label}: te vorderen btw` },
    { accountId: a.vatSettlement, amountCents: -payableCents, description: `${label}: af te dragen of terug te vragen` },
    { accountId: a.vatRounding, amountCents: roundingCents, description: `${label}: afrondingsverschil` },
  ]);
  if (lines.length > 0) assertValidJournalLines(lines);
  return { roundingCents, lines };
}

/**
 * The VAT closing of a quarter (PLAN.md 7, last row). `lines` are all journal lines with a VAT date in
 * the quarter that have a rubric or are on a VAT account. The entry clears Te betalen btw and Te
 * vorderen btw for those postings, puts the rounded payable on Btw-afdracht and the rounding
 * difference on Afrondingsverschillen btw-aangifte.
 *
 * `corrections` are the same kind of lines of the corrections on earlier quarters that go along (B251).
 * They are not in `lines`. The return and the entry are over both; their 3b amounts stay out (B253).
 *
 * The VAT accounts must hold exactly the VAT of the rubrics; otherwise the return and the ledger
 * disagree and closing is refused.
 */
export function buildVatClosing(input: { lines: readonly VatClosingLineInput[]; corrections?: readonly VatClosingLineInput[]; accounts: VatClosingAccounts }): VatClosing {
  const quarter = totalsOnVatAccounts(input.lines);
  const corrections = input.corrections && totalsOnVatAccounts(withoutRubric3b(input.corrections));
  const totals = corrections ? addTotals(quarter.rubrics, corrections.rubrics) : quarter;
  const vatReturn = roundVatReturn(totals);
  const payableCents = vatReturn.total.roundedCents;
  const closing: VatClosing = { vatReturn, payableCents, ...settlementEntry(totals, payableCents, input.accounts, 'Btw-afsluiting') };
  if (corrections) {
    closing.parts = perRubric((r) => ({ quarter: quarter.rubrics[r], corrections: corrections.rubrics[r] }));
  }
  return closing;
}

function perRubric<T>(value: (rubric: Rubric) => T): Record<Rubric, T> {
  return Object.fromEntries(RUBRICS.map((r) => [r, value(r)])) as Record<Rubric, T>;
}

function addTotals(a: RubricTotals['rubrics'], b: RubricTotals['rubrics']): RubricTotals {
  const rubrics = perRubric((r) => ({ baseCents: sumCents([a[r].baseCents, b[r].baseCents]), vatCents: sumCents([a[r].vatCents, b[r].vatCents]) }));
  const due5aCents = sumCents(DUE_RUBRICS.map((r) => rubrics[r].vatCents));
  const input5bCents = rubrics['5b'].vatCents;
  return { rubrics, due5aCents, input5bCents, totalCents: sumCents([due5aCents, -input5bCents]) };
}

// ===== Supplementary return =====

/** Eight rubrics have VAT, and each rounds by less than a euro (B252). */
const MAX_SUPPLEMENT_ROUNDING_CENTS = 800;

export interface VatSupplement {
  /** Every rubric as it should have been, exact and rounded (B9). */
  vatReturn: VatReturn;
  /** "Totaalbedrag eerdere btw-aangifte over dit tijdvak". */
  priorPayableCents: Cents;
  /** The rounded total minus the prior amount: positive is to pay, negative to get back. */
  payableCents: Cents;
  /** What goes to Afrondingsverschillen: negative is in our favour, positive a cost. Always under EUR 8. */
  roundingCents: Cents;
  /** The closing entry; empty when the corrections change no VAT. */
  lines: JournalLineDraft[];
}

/**
 * The supplementary return over a closed quarter (B252).
 *
 * - `base`: the rubrics of the return, or of the last supplement over the quarter, as stored. Only the exact
 *   amounts count.
 * - `priorPayableCents`: what the return and the earlier supplements made payable, rounded as filed.
 * - `corrections`: the journal lines with a rubric or on a VAT account of all corrections open on the quarter.
 * - `rubric3bCents`: 3b as it should be, from `rubric3bOfQuarter`. The 3b lines in `corrections` are not added to it (B253).
 *
 * Refused when the VAT of the corrections is not what they have on the VAT accounts, and when the prior amount
 * cannot be that of `base`.
 */
export function buildVatSupplement(input: {
  base: Readonly<Record<Rubric, { exact: VatReturnAmounts }>>;
  priorPayableCents: Cents;
  corrections: readonly VatClosingLineInput[];
  rubric3bCents: Cents;
  accounts: VatClosingAccounts;
}): VatSupplement {
  const { priorPayableCents } = input;
  const corrections = totalsOnVatAccounts(withoutRubric3b(input.corrections));
  const base = perRubric((r) => (r === '3b' ? { ...input.base[r].exact, baseCents: input.rubric3bCents } : input.base[r].exact));
  const vatReturn = roundVatReturn(addTotals(base, corrections.rubrics));
  const payableCents = sumCents([vatReturn.total.roundedCents, -priorPayableCents]);
  const entry = settlementEntry(corrections, payableCents, input.accounts, 'Btw-suppletie');
  if (Math.abs(entry.roundingCents) >= MAX_SUPPLEMENT_ROUNDING_CENTS) {
    throw new VatClosingError('prior_amount_mismatch', `The prior amount ${priorPayableCents} does not belong to the earlier return: a rounding difference of ${entry.roundingCents}`);
  }
  return { vatReturn, priorPayableCents, payableCents, ...entry };
}

// ===== Dates and quarters =====

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIso(date: string): Date {
  const m = ISO.exec(date);
  if (!m) throw new Error(`Not an ISO date: ${date}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.toISOString().slice(0, 10) !== date) throw new Error(`Not a valid date: ${date}`);
  return d;
}

/** The ISO date `days` days after (or before) `date`. */
export function shiftDate(date: string, days: number): string {
  const d = parseIso(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function quarterRange(year: number, quarter: number): { start: string; end: string } {
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || ![1, 2, 3, 4].includes(quarter)) throw new Error(`No quarter ${year} Q${quarter}`);
  const startMonth = (quarter - 1) * 3 + 1;
  const start = `${year}-${String(startMonth).padStart(2, '0')}-01`;
  const end = shiftDate(quarter === 4 ? `${year + 1}-01-01` : `${year}-${String(startMonth + 3).padStart(2, '0')}-01`, -1);
  return { start, end };
}

export function quarterOf(date: string): { year: number; quarter: number; start: string; end: string } {
  const d = parseIso(date);
  const year = d.getUTCFullYear();
  const quarter = Math.floor(d.getUTCMonth() / 3) + 1;
  return { year, quarter, ...quarterRange(year, quarter) };
}

/**
 * The quarters of `year` that need a VAT closing before the year can be closed: all four, or from the
 * quarter of the bookkeeping start date when the bookkeeping starts in that year.
 */
export function quartersToClose(year: number, bookkeepingStartDate: string | null): { year: number; quarter: number; start: string; end: string }[] {
  const all = [1, 2, 3, 4].map((q) => ({ year, quarter: q, ...quarterRange(year, q) }));
  if (!bookkeepingStartDate) return all;
  return all.filter((q) => q.end >= bookkeepingStartDate);
}

// ===== Year closing entry =====

export interface AccountBalance {
  accountId: string;
  type: string;
  systemRole: string | null;
  /** ledger_accounts.closes_at_year_end. The services always give it; without it the rule of the sole proprietorship counts (B32). */
  closesAtYearEnd?: boolean;
  /** Balance on 31-12 (debit positive). */
  balanceCents: Cents;
}

export interface YearClosing {
  /** Profit (positive) or loss (negative): minus the sum of the revenue and expense balances, also of earlier years (B79). */
  resultCents: Cents;
  /** Net balance of the equity accounts that are closed: the private accounts (debit positive: more withdrawn than deposited). */
  privateCents: Cents;
  lines: JournalLineDraft[];
}

/** Whether the account goes to 0 when the year is closed: a property of the account (B106). The account the result goes to never does. */
export function isYearClosingAccount(a: Pick<AccountBalance, 'type' | 'systemRole' | 'closesAtYearEnd'>): boolean {
  if (a.systemRole === 'equity') return false;
  return a.closesAtYearEnd ?? closesAtYearEnd(legalFormProfile(DEFAULT_LEGAL_FORM), a.type as AccountType);
}

/**
 * The year closing entry per 31-12 (PLAN.md 5.6): every account that closes at year end goes to zero
 * against the account with the role `equity`. Other equity accounts, like share capital, keep their balance.
 */
export function buildYearClosing(input: { balances: readonly AccountBalance[]; equityAccountId: string; closingLine?: string }): YearClosing {
  let result = 0n;
  let priv = 0n;
  let total = 0n;
  const lines: JournalLineDraft[] = [];
  for (const b of input.balances) {
    assertCents(b.balanceCents);
    if (b.accountId === input.equityAccountId || !isYearClosingAccount(b) || b.balanceCents === 0) continue;
    const bal = BigInt(b.balanceCents);
    if (b.type === 'equity') priv += bal;
    else result -= bal;
    total += bal;
    lines.push({ accountId: b.accountId, amountCents: -b.balanceCents, description: 'Afsluiting boekjaar' });
  }
  if (total !== 0n) lines.push({ accountId: input.equityAccountId, amountCents: Number(total), description: input.closingLine ?? legalFormProfile(DEFAULT_LEGAL_FORM).words.closingLine });
  if (lines.length > 0) assertValidJournalLines(lines);
  const norm = (n: bigint) => (n === 0n ? 0 : Number(n));
  return { resultCents: norm(result), privateCents: norm(priv), lines };
}
