import { EITHER_SIDE_ROLES } from './ledger-chart';
import { type Cents } from './money';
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
  /** VAT date: drives the VAT report (B6, B10, O6). */
  vatDate: string;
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
function isResultOfEarlierYears(l: ReportLine): boolean {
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

/** Whether a result of before the year of `date` is still to be appropriated (B119). */
export function hasUnappropriatedResult(accounts: readonly ReportAccount[], lines: readonly ReportLine[], date: string): boolean {
  const start = `${date.slice(0, 4)}-01-01`;
  // Without the closing of the year itself: its result is not of an earlier year.
  const sheet = balanceSheet(accounts, lines.filter((l) => !(l.fiscalYearClosingId && l.date >= start)), date);
  const code = accounts.find((a) => a.systemRole === 'equity')?.code;
  return sheet.priorYearsResultCents !== 0 || (code !== undefined && (sheet.balances[code] ?? 0) !== 0);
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

export interface VatDrillLine extends ReportLine {
  vatRubric: Rubric;
  vatComponent: VatComponent;
  /** What this line adds to its rubric, with the sign of the return. */
  reportedCents: Cents;
}

export interface VatReport extends RubricTotals {
  period: Period;
  /** Every line with a rubric and a VAT date in the period: the drill-down. */
  lines: VatDrillLine[];
}

/**
 * The VAT return of a period by VAT date, with exact amounts (whole-euro rounding, B9, belongs to
 * the VAT closing). The drill-down of each rubric adds up to its amount.
 */
export function vatReport(lines: readonly ReportLine[], period: Period): VatReport {
  assertPeriod(period);
  const selected: VatDrillLine[] = [];
  for (const l of lines) {
    if (!l.vatRubric || !isDutchRubric(l.vatRubric) || !l.vatComponent || !inPeriod(l.vatDate, period)) continue;
    selected.push({ ...l, vatRubric: l.vatRubric, vatComponent: l.vatComponent, reportedCents: reportedCents(l) });
  }
  selected.sort((a, b) => (a.vatDate !== b.vatDate ? (a.vatDate < b.vatDate ? -1 : 1) : a.entryNo !== b.entryNo ? a.entryNo - b.entryNo : a.lineNo - b.lineNo));
  return { period, ...sumByRubric(selected), lines: selected };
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

// ===== Ledger account statement (grootboekkaart) =====

export interface StatementLine extends ReportLine {
  /** Balance after this line, debit positive. */
  balanceCents: Cents;
}

export interface LedgerStatement {
  accountId: string;
  period: Period;
  openingBalanceCents: Cents;
  lines: StatementLine[];
  debitCents: Cents;
  creditCents: Cents;
  closingBalanceCents: Cents;
}

/** Opening balance before the period, the lines in the period in booking order with a running balance, and the closing balance. */
export function ledgerStatement(accountId: string, lines: readonly ReportLine[], period: Period): LedgerStatement {
  assertPeriod(period);
  let balance = 0n;
  const inRange: ReportLine[] = [];
  for (const l of lines) {
    if (l.accountId !== accountId || l.date > period.to) continue;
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
  return { accountId, period, openingBalanceCents, lines: out, debitCents: toCents(debit), creditCents: toCents(credit), closingBalanceCents: toCents(balance) };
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
}

export interface PeriodStatus {
  year: number;
  yearClosed: { closedAt: string } | null;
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
): PeriodStatus {
  const closing = closings.find((c) => c.year === year);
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
    };
  });
  return { year, yearClosed: closing ? { closedAt: closing.closedAt } : null, quarters };
}
