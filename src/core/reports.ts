import { EITHER_SIDE_ROLES } from './ledger-chart';
import { type Cents } from './money';
import { type QuarterBooks, type QuarterState, openQuarters, quarterState } from './quarter-state';
import { type AccountType } from './seed-data';
import { type Rubric, type VatComponent, type VatTag, isDutchRubric } from './vat';
import { type RubricTotals, reportedCents, sumByRubric } from './vat-report';

/**
 * Reports (SPEC.md 8, PLAN.md fase 6): pure functions over journal lines. Every report reads only
 * journal entries, journal lines and ledger accounts. Positive is debit, negative is credit; reports
 * turn that into the sign a reader expects (revenue, liabilities and equity positive).
 */

export interface ReportAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  systemRole?: string | null;
  /** Belgium, classes 69 and 79: says where the result went, and is no part of it (BE58). */
  appropriation?: boolean;
}

/** A journal line with what reports need of its entry. */
export interface ReportLine {
  entryId: string;
  entryNo: number;
  /** Entry date: drives profit and loss, balance sheet, open items and ledger cards. */
  date: string;
  /** VAT date: drives the VAT report (B6, B10, O6), unless `vatCounting` says otherwise. */
  vatDate: string;
  /** How the entry counts in the VAT report; without it like an ordinary entry. */
  vatCounting?: VatCounting;
  /** The entry comes from an auditfile: no return made here holds its VAT. */
  imported?: boolean;
  sourceType: string;
  /** Set on the closing entry of a fiscal year closing (PLAN.md 5.6). */
  fiscalYearClosingId?: string | null;
  /** The document or record the entry was booked from (sales invoice, purchase document, bank transaction, ...). */
  sourceId?: string | null;
  entryDescription: string;
  lineNo: number;
  accountId: string;
  /** Code of the account, where the report needs it (grid 81, 82 or 83 on the Belgian VAT return). */
  accountCode?: string | null;
  amountCents: Cents;
  description?: string | null;
  vatCodeId?: string | null;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
  contactId?: string | null;
  salesInvoiceId?: string | null;
  purchaseDocumentId?: string | null;
}

export interface Period {
  /** First day, inclusive (YYYY-MM-DD). */
  from: string;
  /** Last day, inclusive (YYYY-MM-DD). */
  to: string;
}

export class ReportError extends Error {}

// ===== Dates and periods =====

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(s: string): boolean {
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
}

function assertDate(s: string, label = 'date'): void {
  if (!isIsoDate(s)) throw new ReportError(`${label} must be a valid date (YYYY-MM-DD), got ${s}`);
}

export function assertPeriod(p: Period): void {
  assertDate(p.from, 'from');
  assertDate(p.to, 'to');
  if (p.from > p.to) throw new ReportError('from must not be after to');
}

const inPeriod = (date: string, p: Period) => date >= p.from && date <= p.to;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const toUtc = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));

export function quarterOf(date: string): { year: number; quarter: 1 | 2 | 3 | 4 } {
  assertDate(date);
  return { year: Number(date.slice(0, 4)), quarter: (Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1) as 1 | 2 | 3 | 4 };
}

function lastDayOfMonth(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

export function quarterPeriod(year: number, quarter: number): Period {
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || ![1, 2, 3, 4].includes(quarter)) throw new ReportError('invalid quarter');
  const firstMonth = (quarter - 1) * 3 + 1;
  return { from: `${pad(year, 4)}-${pad(firstMonth)}-01`, to: lastDayOfMonth(year, firstMonth + 2) };
}

export function monthPeriod(year: number, month: number): Period {
  if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) throw new ReportError('invalid month');
  return { from: `${pad(year, 4)}-${pad(month)}-01`, to: lastDayOfMonth(year, month) };
}

export function yearPeriod(year: number): Period {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) throw new ReportError('invalid year');
  return { from: `${pad(year, 4)}-01-01`, to: `${pad(year, 4)}-12-31` };
}

/** Deadline of the quarterly VAT return: the last day of the month after the quarter, also on a weekend day (B159). */
export function vatReturnDueDate(year: number, quarter: number): string {
  const end = quarterPeriod(year, quarter).to;
  const month = Number(end.slice(5, 7)) + 1;
  return month > 12 ? lastDayOfMonth(year + 1, 1) : lastDayOfMonth(year, month);
}

/** A period given as from/to, as a quarter or month of a year, or as a whole year. Exactly one form. */
export function resolvePeriod(input: { from?: string; to?: string; year?: number; quarter?: number; month?: number }): Period {
  const byDates = input.from !== undefined || input.to !== undefined;
  const byYear = input.year !== undefined || input.quarter !== undefined || input.month !== undefined;
  if (byDates && byYear) throw new ReportError('give either from and to, or year (and quarter)');
  if (byDates) {
    if (input.from === undefined || input.to === undefined) throw new ReportError('give both from and to');
    const p = { from: input.from, to: input.to };
    assertPeriod(p);
    return p;
  }
  if (input.year === undefined) throw new ReportError('give from and to, or a year');
  if (input.quarter !== undefined && input.month !== undefined) throw new ReportError('give a quarter or a month, not both');
  if (input.month !== undefined) return monthPeriod(input.year, input.month);
  return input.quarter === undefined ? yearPeriod(input.year) : quarterPeriod(input.year, input.quarter);
}

/** Whole days after the due date (0 when not yet due or without a due date). */
export function daysOverdue(dueDate: string | null, asOf: string): number {
  if (!dueDate) return 0;
  assertDate(dueDate, 'dueDate');
  assertDate(asOf, 'asOf');
  return Math.max(0, Math.round((toUtc(asOf) - toUtc(dueDate)) / 86_400_000));
}

// ===== Sums =====

class Sums {
  private readonly map = new Map<string, bigint>();
  add(key: string, cents: Cents): void {
    this.map.set(key, (this.map.get(key) ?? 0n) + BigInt(cents));
  }
  get(key: string): Cents {
    return toCents(this.map.get(key) ?? 0n);
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
}

function toCents(n: bigint): Cents {
  const v = Number(n);
  if (!Number.isSafeInteger(v)) throw new ReportError('amount out of range');
  return v === 0 ? 0 : v;
}

const neg = (c: Cents): Cents => (c === 0 ? 0 : -c);
const sum = (values: readonly Cents[]): Cents => toCents(values.reduce((a, v) => a + BigInt(v), 0n));

function accountIndex(accounts: readonly ReportAccount[]): Map<string, ReportAccount> {
  return new Map(accounts.map((a) => [a.id, a]));
}

function accountOf(index: Map<string, ReportAccount>, id: string): ReportAccount {
  const a = index.get(id);
  if (!a) throw new ReportError(`Unknown ledger account ${id}`);
  return a;
}

export interface AccountAmount {
  accountId: string;
  code: string;
  name: string;
  amountCents: Cents;
}

/** The side of the balance sheet an account is on; a current account follows its balance (B118). */
function sideOf(a: ReportAccount, balance: Cents): AccountType {
  if (a.systemRole && EITHER_SIDE_ROLES.has(a.systemRole)) return balance > 0 ? 'asset' : 'liability';
  return a.type;
}

function rows(index: Map<string, ReportAccount>, sums: Sums, type: AccountType, sign: 1 | -1): AccountAmount[] {
  return sums
    .keys()
    .map((id) => accountOf(index, id))
    .filter((a) => sideOf(a, sums.get(a.id)) === type)
    .map((a) => ({ accountId: a.id, code: a.code, name: a.name, amountCents: sign === 1 ? sums.get(a.id) : neg(sums.get(a.id)) }))
    .filter((r) => r.amountCents !== 0)
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

// ===== Profit and loss =====

export interface ProfitAndLoss {
  period: Period;
  /** Revenue per account, credit positive. */
  revenue: AccountAmount[];
  /** Expenses per account, debit positive. */
  expenses: AccountAmount[];
  revenueTotalCents: Cents;
  expenseTotalCents: Cents;
  /** Revenue minus expenses (and minus corporate income tax): positive is profit. */
  resultCents: Cents;
  /**
   * Only with an account for corporate income tax (a bv): the result before that tax, and the tax (negative
   * when it comes back). The tax is then not one of the expenses.
   */
  resultBeforeTaxCents?: Cents;
  corporateIncomeTaxCents?: Cents;
  /** Only in a stichting or vereniging, over a calendar year: where the result went (B170). */
  allocation?: ResultAllocation;
}

export interface ResultAllocation {
  /** Per equity account what it got from the result, credit positive (negative: taken from it). */
  accounts: AccountAmount[];
  /** Result of the year that is not on the equity yet, because the year is not closed. */
  pendingCents: Cents;
  /** Result of earlier years that the closing of this year took along, subtracted to end at the result of the year. */
  earlierYearsCents: Cents;
  /** Booked on the equity in one entry with other accounts (net, credit positive): not in the statement, not in the sum. */
  directCents: Cents;
}

/**
 * An opening balance on 1 January is what earlier years left behind. On a revenue or expense account that is
 * result of an earlier year that was not closed, not result of the year it is dated in (B79).
 */
export function isResultOfEarlierYears(l: ReportLine): boolean {
  return l.sourceType === 'opening_balance' && l.date.endsWith('-01-01');
}

/**
 * Revenue and expense accounts over the period, by entry date. The closing entry of a fiscal year
 * closing moves the result to equity and is left out, so a closed year still shows its result. It is
 * recognised by its closing row, not by its source type, which the database allows without one. Result of
 * earlier years in an opening balance is left out too (B79).
 */
export function profitAndLoss(accounts: readonly ReportAccount[], lines: readonly ReportLine[], period: Period): ProfitAndLoss {
  assertPeriod(period);
  const index = accountIndex(accounts);
  const sums = new Sums();
  for (const l of lines) {
    if (!inPeriod(l.date, period) || l.fiscalYearClosingId || isResultOfEarlierYears(l)) continue;
    const a = accountOf(index, l.accountId);
    if ((a.type === 'revenue' || a.type === 'expense') && !a.appropriation) sums.add(a.id, l.amountCents);
  }
  const revenue = rows(index, sums, 'revenue', -1);
  const tax = accounts.find((a) => a.systemRole === 'corporate_income_tax');
  const expenses = rows(index, sums, 'expense', 1).filter((r) => r.accountId !== tax?.id);
  const revenueTotalCents = sum(revenue.map((r) => r.amountCents));
  const expenseTotalCents = sum(expenses.map((r) => r.amountCents));
  const beforeTax = revenueTotalCents - expenseTotalCents;
  const totals = { period, revenue, expenses, revenueTotalCents, expenseTotalCents };
  if (!tax) return { ...totals, resultCents: beforeTax };
  const taxCents = sums.get(tax.id);
  return { ...totals, resultCents: beforeTax - taxCents, resultBeforeTaxCents: beforeTax, corporateIncomeTaxCents: taxCents };
}

/**
 * Where the result of a calendar year went (B170): the closing entry, and entries that only move between equity
 * accounts. Together with what is pending, minus result of earlier years, that is the result of the year. Undefined
 * for an imported year: how that was closed is not in the auditfile in a form we know.
 */
export function resultAllocation(accounts: readonly ReportAccount[], lines: readonly ReportLine[], year: number): ResultAllocation | undefined {
  const period = yearPeriod(year);
  if (lines.some((l) => l.sourceType === 'ledger_import' && inPeriod(l.date, period))) return undefined;
  const index = accountIndex(accounts);
  const { resultCents } = profitAndLoss(accounts, lines, period);
  const isEquity = (l: ReportLine) => accountOf(index, l.accountId).type === 'equity';
  const entries = new Map<string, ReportLine[]>();
  for (const l of lines) if (inPeriod(l.date, period) && l.sourceType !== 'opening_balance') entries.set(l.entryId, [...(entries.get(l.entryId) ?? []), l]);
  const moved = new Sums();
  const totals = new Sums();
  // Per account, so that a closing that comes out at 0 for the equity still counts, and a reversed one does not.
  const closings = new Sums();
  for (const entry of entries.values()) {
    const equity = entry.filter(isEquity);
    const closing = entry.some((l) => l.fiscalYearClosingId);
    if (closing) for (const l of entry) closings.add(l.accountId, l.amountCents);
    for (const l of equity) {
      if (closing || equity.length === entry.length) moved.add(l.accountId, l.amountCents);
      totals.add(closing ? 'closing' : equity.length === entry.length ? 'transfer' : 'direct', l.amountCents);
    }
  }
  const closedCents = neg(totals.get('closing'));
  const closed = closings.keys().some((id) => closings.get(id) !== 0);
  return {
    accounts: rows(index, moved, 'equity', -1),
    pendingCents: closed ? 0 : resultCents,
    earlierYearsCents: closed ? closedCents - resultCents : 0,
    directCents: neg(totals.get('direct')),
  };
}

// ===== Balance sheet =====

export interface BalanceSheet {
  date: string;
  /** Asset accounts, debit positive (a contra asset or an overdrawn bank is negative). */
  assets: AccountAmount[];
  /** Liability accounts, credit positive. */
  liabilities: AccountAmount[];
  /** Equity accounts (equity, private deposits and withdrawals), credit positive. */
  equity: AccountAmount[];
  /** Balance per account code of every balance sheet account that is not zero, debit positive. */
  balances: Record<string, Cents>;
  assetsCents: Cents;
  liabilitiesCents: Cents;
  equityCents: Cents;
  /**
   * "Resultaat lopend boekjaar": revenue minus expenses not yet closed into equity (PLAN.md 6). The
   * year-end closing entry zeroes the revenue and expense accounts, so what is left is not closed.
   */
  resultCents: Cents;
  /** The part of resultCents booked in the calendar year of `date`. */
  currentYearResultCents: Cents;
  /** The part of resultCents from earlier years that are not closed yet, also from an opening balance (B79). */
  priorYearsResultCents: Cents;
  /** Liabilities + equity + result. */
  liabilitiesAndEquityCents: Cents;
  /** assets = liabilities + equity + result; false only if the lines themselves do not balance. */
  balanced: boolean;
  /**
   * Only for a legal form whose result is appropriated after the year (a bv): whether this balance sheet still
   * has the result of a finished year that is not appropriated (B85, B117).
   */
  beforeAppropriation?: boolean;
}

/** The balance sheet as of `date` (inclusive), from every line up to that date. */
export function balanceSheet(accounts: readonly ReportAccount[], lines: readonly ReportLine[], date: string): BalanceSheet {
  assertDate(date);
  const index = accountIndex(accounts);
  const yearStart = `${date.slice(0, 4)}-01-01`;
  const sums = new Sums();
  let result = 0n;
  let currentYear = 0n;
  let openingResult = 0n;
  // Net amount per account of the closing entries of this year: a reopened closing adds up to zero.
  const closing = new Sums();
  for (const l of lines) {
    if (l.date > date) continue;
    if (l.date >= yearStart && l.fiscalYearClosingId) closing.add(l.accountId, l.amountCents);
    const a = accountOf(index, l.accountId);
    if (a.type === 'revenue' || a.type === 'expense') {
      result -= BigInt(l.amountCents);
      if (l.date < yearStart) continue;
      if (isResultOfEarlierYears(l)) openingResult -= BigInt(l.amountCents);
      else currentYear -= BigInt(l.amountCents);
    } else {
      sums.add(a.id, l.amountCents);
    }
  }
  // The closing entry of the year also clears the result of earlier years in its opening balance (B79).
  if (accounts.some((a) => closing.get(a.id) !== 0)) currentYear += openingResult;
  const assets = rows(index, sums, 'asset', 1);
  const liabilities = rows(index, sums, 'liability', -1);
  const equity = rows(index, sums, 'equity', -1);
  const balances: Record<string, Cents> = {};
  for (const r of [...assets, ...liabilities, ...equity]) balances[r.code] = sums.get(r.accountId);
  const assetsCents = sum(assets.map((r) => r.amountCents));
  const liabilitiesCents = sum(liabilities.map((r) => r.amountCents));
  const equityCents = sum(equity.map((r) => r.amountCents));
  const resultCents = toCents(result);
  const currentYearResultCents = toCents(currentYear);
  const liabilitiesAndEquityCents = sum([liabilitiesCents, equityCents, resultCents]);
  const priorYearsResultCents = toCents(result - currentYear);
  const unappropriated = accounts.find((a) => a.systemRole === 'equity');
  const appropriation = accounts.some((a) => a.systemRole === 'other_reserves')
    ? { beforeAppropriation: (unappropriated !== undefined && sums.get(unappropriated.id) !== 0) || priorYearsResultCents !== 0 || (date.endsWith('-12-31') && currentYearResultCents !== 0) }
    : {};
  return {
    date,
    assets,
    liabilities,
    equity,
    balances,
    assetsCents,
    liabilitiesCents,
    equityCents,
    resultCents,
    currentYearResultCents,
    priorYearsResultCents,
    liabilitiesAndEquityCents,
    balanced: assetsCents === liabilitiesAndEquityCents,
    ...appropriation,
  };
}

// ===== VAT report =====

/** The questions of the return (Dutch, as on the form). */
export const RUBRIC_LABELS: Record<Rubric | '5a' | 'total', string> = {
  '1a': 'Leveringen/diensten belast met hoog tarief',
  '1b': 'Leveringen/diensten belast met laag tarief',
  '1c': 'Leveringen/diensten belast met overige tarieven, behalve 0%',
  '1d': 'Privégebruik',
  '1e': 'Leveringen/diensten belast met 0% of niet bij u belast',
  '2a': 'Leveringen/diensten waarbij de omzetbelasting naar u is verlegd',
  '3a': 'Leveringen naar landen buiten de EU (uitvoer)',
  '3b': 'Leveringen naar of diensten in landen binnen de EU',
  '3c': 'Installatie/afstandsverkopen binnen de EU',
  '4a': 'Leveringen/diensten uit landen buiten de EU',
  '4b': 'Leveringen/diensten uit landen binnen de EU',
  '5a': 'Verschuldigde omzetbelasting',
  '5b': 'Voorbelasting',
  total: 'Totaal te betalen of terug te vragen',
};

/** Rubrics that exist on the return but are not filled in v1 (B1); the report shows them as not supported. */
export const UNSUPPORTED_RUBRICS: readonly Rubric[] = ['1c', '1d', '3a', '3c'];

/**
 * How an entry counts in a report of VAT per period (B256):
 * - `entry`: an ordinary entry, on its VAT date;
 * - `along`: a correction that went along in the return of a quarter, on a day `on` in that quarter;
 * - `supplement`, `open`: a correction in a supplement or in no return yet, which counts in no quarter.
 */
export type VatCounting =
  | { as: 'entry' }
  | { as: 'along'; on: string; /** The first day of the quarter it corrects. */ corrects: string }
  | { as: 'supplement' }
  | { as: 'open' };

/** What is known of a correction on a closed quarter: which one, and the return or supplement it is declared in. */
export interface VatCorrectionState {
  periodStart: string;
  declaredIn: { kind: 'return' | 'supplement'; periodStart: string; periodEnd: string } | null;
}

/** A correction that went along counts on its own VAT date when that lies in the quarter of the return, otherwise on the first day of it. */
export function vatCounting(vatDate: string, correction: VatCorrectionState | null): VatCounting {
  if (!correction) return { as: 'entry' };
  const { declaredIn, periodStart: corrects } = correction;
  if (!declaredIn) return { as: 'open' };
  if (declaredIn.kind === 'supplement') return { as: 'supplement' };
  const within = inPeriod(vatDate, { from: declaredIn.periodStart, to: declaredIn.periodEnd });
  return { as: 'along', on: within ? vatDate : declaredIn.periodStart, corrects };
}

export interface VatDrillLine extends ReportLine {
  vatRubric: Rubric;
  vatComponent: VatComponent;
  /** The day on which it counts: its VAT date, or for a correction that went along one in the quarter of that return. */
  countsOn: string;
  /** What this line adds to its rubric, with the sign of the return. */
  reportedCents: Cents;
}

export interface VatReport extends RubricTotals {
  period: Period;
  /** The three parts of the totals: the entries of the period, the corrections that went along in its returns, and what comes from an auditfile. */
  own: RubricTotals;
  corrections: RubricTotals;
  imported: RubricTotals;
  /** `own` and `corrections` together: what the returns made here hold. */
  declared: RubricTotals;
  /** The corrections that went along, also those that add no amount because they only have rubric 3b. */
  correctionEntryIds: string[];
  /** Every line that counts in the period: the drill-down. */
  lines: VatDrillLine[];
}

/** An imported line counts on its VAT date: what the previous package declared is no correction in a return made here. */
const countingOf = (l: ReportLine): VatCounting => (l.imported ? undefined : l.vatCounting) ?? { as: 'entry' };

/**
 * The VAT return of a period with exact amounts (whole-euro rounding, B9, belongs to the VAT closing). An ordinary
 * entry counts on its VAT date and a correction as its `vatCounting` says (B256), without its rubric 3b (B253). So
 * `declared` over a closed quarter is its return; imported lines are in the totals and a part of their own. The
 * drill-down of each rubric adds up to its amount.
 */
export function vatReport(lines: readonly ReportLine[], period: Period): VatReport {
  assertPeriod(period);
  const selected: VatDrillLine[] = [];
  const along = new Set<string>();
  for (const l of lines) {
    if (!l.vatRubric || !isDutchRubric(l.vatRubric) || !l.vatComponent) continue;
    const counting = countingOf(l);
    if (counting.as === 'open' || counting.as === 'supplement') continue;
    const countsOn = counting.as === 'along' ? counting.on : l.vatDate;
    if (!inPeriod(countsOn, period)) continue;
    if (counting.as === 'along') {
      along.add(l.entryId);
      if (l.vatRubric === '3b') continue;
    }
    selected.push({ ...l, vatRubric: l.vatRubric, vatComponent: l.vatComponent, countsOn, reportedCents: reportedCents(l) });
  }
  selected.sort((a, b) => (a.countsOn !== b.countsOn ? (a.countsOn < b.countsOn ? -1 : 1) : a.entryNo !== b.entryNo ? a.entryNo - b.entryNo : a.lineNo - b.lineNo));
  const isAlong = (l: ReportLine) => countingOf(l).as === 'along';
  return {
    period,
    ...sumByRubric(selected),
    own: sumByRubric(selected.filter((l) => !isAlong(l) && !l.imported)),
    corrections: sumByRubric(selected.filter(isAlong)),
    imported: sumByRubric(selected.filter((l) => l.imported)),
    declared: sumByRubric(selected.filter((l) => !l.imported)),
    correctionEntryIds: [...along],
    lines: selected,
  };
}

/** The lines behind one rubric (both components, or one). */
export function drillDown(report: VatReport, rubric: Rubric, component?: VatComponent): VatDrillLine[] {
  return report.lines.filter((l) => l.vatRubric === rubric && (!component || l.vatComponent === component));
}

// ===== ICP list =====

export interface IcpCustomer {
  contactId: string | null;
  name: string | null;
  vatId: string | null;
  countryCode: string | null;
}

export interface IcpLine {
  amountCents: Cents;
  vatDate: string;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
  customer: IcpCustomer | null;
}

export interface IcpRow {
  /** Normalised VAT id of the customer, or null when unknown. */
  vatId: string | null;
  countryCode: string | null;
  name: string | null;
  contactId: string | null;
  /** Services to this customer (v1 only books EU services in 3b: VEUD). */
  servicesCents: Cents;
}

export interface IcpList {
  period: Period;
  items: IcpRow[];
  /** Equals rubric 3b (base) of the period. */
  totalCents: Cents;
  /** 3b without a customer VAT id: must be resolved before the ICP return. */
  missingVatIdCents: Cents;
}

export function normalizeVatId(vatId: string | null | undefined): string | null {
  const v = (vatId ?? '').replace(/[\s.-]/g, '').toUpperCase();
  return v === '' ? null : v;
}

/**
 * Rubric 3b per customer VAT id per period, for the ICP return (B6, B29: it must match 3b; a credit note
 * counts negative in its own period). The ICP return
 * itself is filed outside the app.
 */
export function icpList(lines: readonly IcpLine[], period: Period): IcpList {
  assertPeriod(period);
  const groups = new Map<string, IcpRow>();
  for (const l of lines) {
    if (l.vatRubric !== '3b' || l.vatComponent !== 'base' || !inPeriod(l.vatDate, period)) continue;
    const vatId = normalizeVatId(l.customer?.vatId);
    const key = vatId ? `vat:${vatId}` : l.customer?.contactId ? `contact:${l.customer.contactId}` : 'unknown';
    let row = groups.get(key);
    if (!row) {
      row = {
        vatId,
        countryCode: vatId && /^[A-Z]{2}/.test(vatId) ? vatId.slice(0, 2) : (l.customer?.countryCode ?? null),
        name: l.customer?.name ?? null,
        contactId: l.customer?.contactId ?? null,
        servicesCents: 0,
      };
      groups.set(key, row);
    }
    row.servicesCents = sum([row.servicesCents, reportedCents(l)]);
  }
  const items = [...groups.values()].sort((a, b) => {
    if (!a.vatId !== !b.vatId) return a.vatId ? -1 : 1;
    const ka = a.vatId ?? a.contactId ?? '';
    const kb = b.vatId ?? b.contactId ?? '';
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const missing = items.filter((i) => !i.vatId);
  return { period, items, totalCents: sum(items.map((i) => i.servicesCents)), missingVatIdCents: sum(missing.map((i) => i.servicesCents)) };
}

// ===== Open items =====

export interface OpenItem {
  kind: 'sales_invoice' | 'purchase_document';
  documentId: string;
  contactId: string | null;
  /** Receivable: what the customer still owes (debit positive). Payable: what we still owe (credit positive). */
  openCents: Cents;
  /** Date of the first line on this document. */
  firstDate: string;
}

export interface OpenItemsSide {
  items: OpenItem[];
  /** Balance on debtors or creditors without a sales invoice or purchase document (memoriaal, history). */
  unallocatedCents: Cents;
  /** Items plus unallocated: equals the balance of the debtors or creditors accounts. */
  totalCents: Cents;
}

export interface OpenItems {
  asOf: string | null;
  receivables: OpenItemsSide;
  payables: OpenItemsSide;
}

/** Open items per sales invoice and purchase document from the debtors and creditors lines, as of a date (inclusive). */
export function openItems(accounts: readonly ReportAccount[], lines: readonly ReportLine[], asOf?: string): OpenItems {
  if (asOf !== undefined) assertDate(asOf, 'asOf');
  const index = accountIndex(accounts);
  const side = (role: 'debtors' | 'creditors'): OpenItemsSide => {
    const kind: OpenItem['kind'] = role === 'debtors' ? 'sales_invoice' : 'purchase_document';
    const sign = role === 'debtors' ? 1 : -1;
    const sums = new Sums();
    const meta = new Map<string, { contactId: string | null; firstDate: string }>();
    let unallocated = 0n;
    for (const l of lines) {
      if (asOf !== undefined && l.date > asOf) continue;
      if (accountOf(index, l.accountId).systemRole !== role) continue;
      const docId = role === 'debtors' ? l.salesInvoiceId : l.purchaseDocumentId;
      if (!docId) {
        unallocated += BigInt(l.amountCents);
        continue;
      }
      sums.add(docId, l.amountCents);
      const m = meta.get(docId);
      if (!m) meta.set(docId, { contactId: l.contactId ?? null, firstDate: l.date });
      else {
        if (!m.contactId && l.contactId) m.contactId = l.contactId;
        if (l.date < m.firstDate) m.firstDate = l.date;
      }
    }
    const items: OpenItem[] = sums
      .keys()
      .map((id) => ({ kind, documentId: id, contactId: meta.get(id)?.contactId ?? null, openCents: sign === 1 ? sums.get(id) : neg(sums.get(id)), firstDate: meta.get(id)?.firstDate ?? '' }))
      .filter((i) => i.openCents !== 0)
      .sort((a, b) => (a.firstDate !== b.firstDate ? (a.firstDate < b.firstDate ? -1 : 1) : a.documentId < b.documentId ? -1 : 1));
    const unallocatedCents = sign === 1 ? toCents(unallocated) : neg(toCents(unallocated));
    return { items, unallocatedCents, totalCents: sum([...items.map((i) => i.openCents), unallocatedCents]) };
  };
  return { asOf: asOf ?? null, receivables: side('debtors'), payables: side('creditors') };
}

// ===== Ledger account statement (grootboekkaart) and trial balance (kolommenbalans) =====

/**
 * Two views of the same journal (B236). `before_closing` leaves out the closing of a year and starts revenue and
 * expenses at 0 on 1 January, as profitAndLoss does. `as_booked` counts every entry, as the auditfile does (B133).
 */
export const LEDGER_VIEWS = ['before_closing', 'as_booked'] as const;
export type LedgerView = (typeof LEDGER_VIEWS)[number];

export interface AccountMovement {
  /** Balances are debit positive. */
  openingBalanceCents: Cents;
  debitCents: Cents;
  creditCents: Cents;
  closingBalanceCents: Cents;
}

export interface StatementLine extends ReportLine {
  /** Balance after this line, debit positive. */
  balanceCents: Cents;
}

/** An entry of a year closing, or its reversal after reopening. */
export interface ClosingEntry {
  entryId: string;
  entryNo: number;
  date: string;
  description: string;
}

export interface LedgerStatement extends AccountMovement {
  accountId: string;
  period: Period;
  view: LedgerView;
  lines: StatementLine[];
  /** Before closing: the closing entries in the period with a line on this account, which are left out. */
  closingEntries: ClosingEntry[];
  /** Before closing, on a revenue or expense account: what earlier years left on it, which is left out; null when that is nothing. */
  earlierYearsResult: AccountMovement | null;
}

export interface TrialBalance {
  period: Period;
  view: LedgerView;
  /** The accounts with a balance or a movement, in the order of `accounts`. */
  items: (AccountMovement & { accountId: string; code: string; name: string; type: AccountType })[];
  /** Before closing: the result of earlier years that is on none of the items, debit positive; null when there is none. */
  earlierYearsResult: AccountMovement | null;
  /** Before closing: the closing entries in the period, which are left out. */
  closingEntries: ClosingEntry[];
}

const isResultAccount = (a: { type: AccountType }) => a.type === 'revenue' || a.type === 'expense';
const hasMovement = (m: AccountMovement) => m.openingBalanceCents !== 0 || m.debitCents !== 0 || m.creditCents !== 0;

/** The lines of one account: what was there before the period, and the rest in booking order with a running balance. */
function accountMovement(lines: readonly ReportLine[], period: Period): AccountMovement & { lines: StatementLine[] } {
  let balance = 0n;
  const inRange: ReportLine[] = [];
  for (const l of lines) {
    if (l.date > period.to) continue;
    // An opening balance entry on the first day is the opening balance of the period (B56).
    if (l.date < period.from || (l.date === period.from && l.sourceType === 'opening_balance')) balance += BigInt(l.amountCents);
    else inRange.push(l);
  }
  const openingBalanceCents = toCents(balance);
  inRange.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.entryNo !== b.entryNo ? a.entryNo - b.entryNo : a.lineNo - b.lineNo));
  let debit = 0n;
  let credit = 0n;
  const out = inRange.map((l) => {
    balance += BigInt(l.amountCents);
    if (l.amountCents > 0) debit += BigInt(l.amountCents);
    else credit -= BigInt(l.amountCents);
    return { ...l, balanceCents: toCents(balance) };
  });
  return { openingBalanceCents, lines: out, debitCents: toCents(debit), creditCents: toCents(credit), closingBalanceCents: toCents(balance) };
}

function closingEntriesOf(lines: readonly ReportLine[]): ClosingEntry[] {
  const entries = new Map(lines.map((l) => [l.entryId, { entryId: l.entryId, entryNo: l.entryNo, date: l.date, description: l.entryDescription }]));
  return [...entries.values()].sort((a, b) => a.entryNo - b.entryNo);
}

/** Opening balance before the period, the lines in the period in booking order with a running balance, and the closing balance. */
export function ledgerStatement(account: Pick<ReportAccount, 'id' | 'type'>, lines: readonly ReportLine[], period: Period, view: LedgerView): LedgerStatement {
  assertPeriod(period);
  const yearStart = `${period.from.slice(0, 4)}-01-01`;
  const counted: ReportLine[] = [];
  const closing: ReportLine[] = [];
  const earlier: ReportLine[] = [];
  for (const l of lines) {
    if (l.accountId !== account.id) continue;
    if (view === 'before_closing' && l.fiscalYearClosingId && inPeriod(l.date, period)) closing.push(l);
    // The closing of an earlier year is among these too: it brings them to 0.
    else if (view === 'before_closing' && isResultAccount(account) && (l.date < yearStart || isResultOfEarlierYears(l))) earlier.push(l);
    else counted.push(l);
  }
  const { lines: _lines, ...earlierYears } = accountMovement(earlier, period);
  const earlierYearsResult = hasMovement(earlierYears) ? earlierYears : null;
  return { accountId: account.id, period, view, ...accountMovement(counted, period), closingEntries: closingEntriesOf(closing), earlierYearsResult };
}

/** The ledger statement of every account side by side. With the row of earlier years, both balances add up to 0. */
export function trialBalance(accounts: readonly ReportAccount[], lines: readonly ReportLine[], period: Period, view: LedgerView): TrialBalance {
  assertPeriod(period);
  const index = accountIndex(accounts);
  const byAccount = new Map<string, ReportLine[]>();
  for (const l of lines) {
    const own = byAccount.get(accountOf(index, l.accountId).id);
    if (own) own.push(l);
    else byAccount.set(l.accountId, [l]);
  }
  const statements = accounts.map((a) => ({ a, s: ledgerStatement(a, byAccount.get(a.id) ?? [], period, view) }));
  const total = (f: (m: AccountMovement) => Cents) => sum(statements.map(({ s }) => (s.earlierYearsResult ? f(s.earlierYearsResult) : 0)));
  const earlierYearsResult = {
    openingBalanceCents: total((m) => m.openingBalanceCents),
    debitCents: total((m) => m.debitCents),
    creditCents: total((m) => m.creditCents),
    closingBalanceCents: total((m) => m.closingBalanceCents),
  };
  return {
    period,
    view,
    items: statements
      .filter(({ s }) => hasMovement(s))
      .map(({ a, s }) => ({ accountId: a.id, code: a.code, name: a.name, type: a.type, openingBalanceCents: s.openingBalanceCents, debitCents: s.debitCents, creditCents: s.creditCents, closingBalanceCents: s.closingBalanceCents })),
    earlierYearsResult: hasMovement(earlierYearsResult) ? earlierYearsResult : null,
    closingEntries: view === 'before_closing' ? closingEntriesOf(lines.filter((l) => l.fiscalYearClosingId && inPeriod(l.date, period))) : [],
  };
}

// ===== Period status =====

export interface PeriodLockInput {
  kind: 'vat' | 'full';
  startDate: string;
  endDate: string;
}

export interface VatReturnInput {
  id: string;
  periodStart: string;
  periodEnd: string;
  payableCents: Cents;
  filedOn: string | null;
}

export interface QuarterStatus {
  quarter: 1 | 2 | 3 | 4;
  from: string;
  to: string;
  /** Entries with VAT lines are refused (quarter closed after the return). */
  vatLocked: boolean;
  /** Every entry is refused (year closed). */
  fullLocked: boolean;
  vatReturn: VatReturnInput | null;
  returnDueDate: string;
  /** Who closes it: the same rule as closing itself. */
  state: QuarterState;
}

export interface PeriodStatus {
  year: number;
  yearClosed: { closedAt: string } | null;
  /** The quarters that are still to be closed before the year can be. */
  quartersToClose: number[];
  quarters: QuarterStatus[];
}

function addDay(date: string): string {
  return new Date(toUtc(date) + 86_400_000).toISOString().slice(0, 10);
}

/** True if the union of the locks covers every day of the period. */
export function locksCover(locks: readonly PeriodLockInput[], p: Period): boolean {
  let next = p.from;
  for (const l of [...locks].sort((a, b) => (a.startDate < b.startDate ? -1 : 1))) {
    if (l.startDate > next) break;
    if (l.endDate >= next) next = addDay(l.endDate);
    if (next > p.to) return true;
  }
  return next > p.to;
}

/** Per quarter of the year: VAT lock, full lock and the VAT return, read from period locks, VAT returns and year closings. */
export function periodStatus(
  year: number,
  locks: readonly PeriodLockInput[],
  returns: readonly VatReturnInput[],
  closings: readonly { year: number; closedAt: string }[],
  { imports, start }: Pick<QuarterBooks, 'imports' | 'start'> = { imports: [], start: null },
): PeriodStatus {
  const closing = closings.find((c) => c.year === year);
  const books: QuarterBooks = { locks, imports, start, vatStart: null };
  const quarters = ([1, 2, 3, 4] as const).map((quarter) => {
    const p = quarterPeriod(year, quarter);
    return {
      quarter,
      from: p.from,
      to: p.to,
      vatLocked: locksCover(locks.filter((l) => l.kind === 'vat'), p),
      fullLocked: locksCover(locks.filter((l) => l.kind === 'full'), p),
      vatReturn: returns.find((r) => r.periodStart === p.from) ?? null,
      returnDueDate: vatReturnDueDate(year, quarter),
      state: quarterState({ start: p.from, end: p.to }, books),
    };
  });
  return { year, yearClosed: closing ? { closedAt: closing.closedAt } : null, quartersToClose: closing ? [] : openQuarters(year, books).map((q) => q.quarter), quarters };
}
