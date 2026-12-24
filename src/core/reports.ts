import { type Cents } from './money';
import { type AccountType } from './seed-data';
import { type VatPeriod, type VatPeriodKind, vatPeriod, vatReturnDueDate } from './periods';
import { type Rubric, type VatComponent } from './vat';
import { type Grid, type GridTotals, gridContributions, sumGrids } from './vat-report';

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
  /** Code of the account, where the report needs it (81, 82 or 83 on the VAT return). */
  accountCode?: string | null;
  amountCents: Cents;
  description?: string | null;
  vatCodeId?: string | null;
  vatRubric?: Rubric | null;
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
const toUtc = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));

/** A quarter or month as a report period. */
export function vatPeriodRange(kind: VatPeriodKind, year: number, number: number): Period {
  const p = vatPeriod(kind, year, number);
  return { from: p.start, to: p.end };
}

export function yearPeriod(year: number): Period {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) throw new ReportError('invalid year');
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

/** A period given as from/to, as a quarter or month of a year, or as a whole year. Exactly one form. */
export function resolvePeriod(input: { from?: string; to?: string; year?: number; quarter?: number; month?: number }): Period {
  const byDates = input.from !== undefined || input.to !== undefined;
  const byYear = input.year !== undefined || input.quarter !== undefined || input.month !== undefined;
  if (byDates && byYear) throw new ReportError('give either from and to, or year (and quarter or month)');
  if (byDates) {
    if (input.from === undefined || input.to === undefined) throw new ReportError('give both from and to');
    const p = { from: input.from, to: input.to };
    assertPeriod(p);
    return p;
  }
  if (input.year === undefined) throw new ReportError('give from and to, or a year');
  if (input.quarter !== undefined && input.month !== undefined) throw new ReportError('give a quarter or a month, not both');
  try {
    if (input.quarter !== undefined) return vatPeriodRange('quarter', input.year, input.quarter);
    if (input.month !== undefined) return vatPeriodRange('month', input.year, input.month);
  } catch (e) {
    throw new ReportError(e instanceof Error ? e.message : String(e));
  }
  return yearPeriod(input.year);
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

function rows(index: Map<string, ReportAccount>, sums: Sums, type: AccountType, sign: 1 | -1): AccountAmount[] {
  return sums
    .keys()
    .map((id) => accountOf(index, id))
    .filter((a) => a.type === type)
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
  /** Revenue minus expenses: positive is profit. */
  resultCents: Cents;
}

/**
 * Revenue and expense accounts over the period, by entry date. The closing entry of a fiscal year
 * closing moves the result to equity and is left out, so a closed year still shows its result. It is
 * recognised by its closing row, not by its source type, which the database allows without one.
 */
export function profitAndLoss(accounts: readonly ReportAccount[], lines: readonly ReportLine[], period: Period): ProfitAndLoss {
  assertPeriod(period);
  const index = accountIndex(accounts);
  const sums = new Sums();
  for (const l of lines) {
    if (!inPeriod(l.date, period) || l.fiscalYearClosingId) continue;
    const a = accountOf(index, l.accountId);
    if (a.type === 'revenue' || a.type === 'expense') sums.add(a.id, l.amountCents);
  }
  const revenue = rows(index, sums, 'revenue', -1);
  const expenses = rows(index, sums, 'expense', 1);
  const revenueTotalCents = sum(revenue.map((r) => r.amountCents));
  const expenseTotalCents = sum(expenses.map((r) => r.amountCents));
  return { period, revenue, expenses, revenueTotalCents, expenseTotalCents, resultCents: revenueTotalCents - expenseTotalCents };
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
  /** The part of resultCents from earlier years that are not closed yet. */
  priorYearsResultCents: Cents;
  /** Liabilities + equity + result. */
  liabilitiesAndEquityCents: Cents;
  /** assets = liabilities + equity + result; false only if the lines themselves do not balance. */
  balanced: boolean;
}

/** The balance sheet as of `date` (inclusive), from every line up to that date. */
export function balanceSheet(accounts: readonly ReportAccount[], lines: readonly ReportLine[], date: string): BalanceSheet {
  assertDate(date);
  const index = accountIndex(accounts);
  const yearStart = `${date.slice(0, 4)}-01-01`;
  const sums = new Sums();
  let result = 0n;
  let currentYear = 0n;
  for (const l of lines) {
    if (l.date > date) continue;
    const a = accountOf(index, l.accountId);
    if (a.type === 'revenue' || a.type === 'expense') {
      result -= BigInt(l.amountCents);
      if (l.date >= yearStart) currentYear -= BigInt(l.amountCents);
    } else {
      sums.add(a.id, l.amountCents);
    }
  }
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
    priorYearsResultCents: toCents(result - currentYear),
    liabilitiesAndEquityCents,
    balanced: assetsCents === liabilitiesAndEquityCents,
  };
}

// ===== VAT report =====

/** The grids of the periodic VAT return (docs/beslissingen.md BE2). */
export const GRID_LABELS: Record<Grid, string> = {
  '00': 'Handelingen onderworpen aan een bijzondere regeling of 0%',
  '01': 'Handelingen met 6% btw',
  '02': 'Handelingen met 12% btw',
  '03': 'Handelingen met 21% btw',
  '44': 'Diensten in de EU, btw verschuldigd door de medecontractant',
  '45': 'Handelingen in België, btw verschuldigd door de medecontractant',
  '46': 'Vrijgestelde intracommunautaire leveringen',
  '47': 'Uitvoer, andere vrijgestelde handelingen en handelingen in het buitenland',
  '48': 'Uitgereikte creditnota’s bij 44 en 46',
  '49': 'Uitgereikte creditnota’s bij de andere handelingen',
  '81': 'Aankoop van handelsgoederen, grond- en hulpstoffen',
  '82': 'Aankoop van diensten en diverse goederen',
  '83': 'Aankoop van bedrijfsmiddelen',
  '84': 'Ontvangen creditnota’s bij 86 en 88',
  '85': 'Ontvangen creditnota’s bij de andere aankopen',
  '86': 'Intracommunautaire verwervingen van goederen',
  '87': 'Andere inkomende handelingen met verlegging van btw',
  '88': 'Ontvangen diensten uit de EU met verlegging van btw',
  '54': 'Verschuldigde btw op 01, 02 en 03',
  '55': 'Verschuldigde btw op 86 en 88',
  '56': 'Verschuldigde btw op 87, behalve invoer',
  '57': 'Verschuldigde btw op invoer met verlegging',
  '59': 'Aftrekbare btw',
  '61': 'Btw-regularisaties in het voordeel van de Staat',
  '62': 'Btw-regularisaties in het voordeel van de aangever',
  '63': 'Terug te storten btw op ontvangen creditnota’s',
  '64': 'Terug te krijgen btw op uitgereikte creditnota’s',
};

/** 61 is on the form, but no booking of the app fills it. */
export const UNSUPPORTED_GRIDS: readonly Grid[] = ['61'];

export interface VatDrillLine extends ReportLine {
  vatRubric: Rubric;
  vatComponent: VatComponent;
  /** What this line adds to each grid, with the sign of the return. */
  contributions: Partial<Record<Grid, Cents>>;
}

export interface VatReport extends GridTotals {
  period: Period;
  /** Every line with a tag and a VAT date in the period: the drill-down. */
  lines: VatDrillLine[];
}

/**
 * The VAT return of a period by VAT date, exact to the cent. The drill-down of each grid adds up to
 * its amount.
 */
export function vatReport(lines: readonly ReportLine[], period: Period): VatReport {
  assertPeriod(period);
  const selected: VatDrillLine[] = [];
  for (const l of lines) {
    if (!l.vatRubric || !l.vatComponent || !inPeriod(l.vatDate, period)) continue;
    selected.push({ ...l, vatRubric: l.vatRubric, vatComponent: l.vatComponent, contributions: gridContributions(l) });
  }
  selected.sort((a, b) => (a.vatDate !== b.vatDate ? (a.vatDate < b.vatDate ? -1 : 1) : a.entryNo !== b.entryNo ? a.entryNo - b.entryNo : a.lineNo - b.lineNo));
  return { period, ...sumGrids(selected), lines: selected };
}

/** The lines behind one grid, with what each adds to it. */
export function drillDown(report: VatReport, grid: Grid): (VatDrillLine & { reportedCents: Cents })[] {
  return report.lines.flatMap((l) => {
    const cents = l.contributions[grid];
    return cents === undefined ? [] : [{ ...l, reportedCents: cents }];
  });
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

export interface VatPeriodStatus extends VatPeriod {
  /** Entries with VAT lines are refused (period closed after the return). */
  vatLocked: boolean;
  /** Every entry is refused (year closed). */
  fullLocked: boolean;
  vatReturn: VatReturnInput | null;
  returnDueDate: string;
}

export interface PeriodStatus {
  year: number;
  yearClosed: { closedAt: string } | null;
  /** Four quarters, twelve months, or a mix in a year in which the business switched. */
  periods: VatPeriodStatus[];
}

function addDay(date: string): string {
  return new Date(toUtc(date) + 86_400_000).toISOString().slice(0, 10);
}

/** True if the union of the locks covers every day of the period. */
function covered(locks: readonly PeriodLockInput[], p: Period): boolean {
  let next = p.from;
  for (const l of [...locks].sort((a, b) => (a.startDate < b.startDate ? -1 : 1))) {
    if (l.startDate > next) break;
    if (l.endDate >= next) next = addDay(l.endDate);
    if (next > p.to) return true;
  }
  return next > p.to;
}

/** Per VAT period of the year: VAT lock, full lock and the VAT return, read from period locks, VAT returns and year closings. */
export function periodStatus(
  year: number,
  periods: readonly VatPeriod[],
  locks: readonly PeriodLockInput[],
  returns: readonly VatReturnInput[],
  closings: readonly { year: number; closedAt: string }[],
): PeriodStatus {
  const closing = closings.find((c) => c.year === year);
  return {
    year,
    yearClosed: closing ? { closedAt: closing.closedAt } : null,
    periods: periods.map((v) => {
      const p = { from: v.start, to: v.end };
      return {
        ...v,
        vatLocked: covered(locks.filter((l) => l.kind === 'vat'), p),
        fullLocked: covered(locks.filter((l) => l.kind === 'full'), p),
        vatReturn: returns.find((r) => r.periodStart === v.start && r.periodEnd === v.end) ?? null,
        returnDueDate: vatReturnDueDate(v),
      };
    }),
  };
}
