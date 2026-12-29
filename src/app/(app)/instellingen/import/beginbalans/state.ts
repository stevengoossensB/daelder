import { type Cents, MoneyError, parseEuro } from '@/core/money';
import type { OpeningBalanceInput, OpeningBalanceSetup, OpeningInvoiceSide, OpeningProblem } from '@/services/opening-balance';

/** What the user has filled in: amounts stay as typed, so nothing is lost when one of them is wrong. */

export type Step = 1 | 2 | 3 | 4;

export interface InvoiceRow {
  key: number;
  contactName: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  total: string;
  vat: string;
  open: string;
}
export interface FlowState {
  step: Step;
  startYear: number;
  amounts: Record<string, { debit: string; credit: string }>;
  sales: InvoiceRow[];
  purchases: InvoiceRow[];
}

export function emptyState(startYear: number): FlowState {
  return { step: 1, startYear, amounts: {}, sales: [], purchases: [] };
}

export const newRow = (rows: readonly InvoiceRow[]): InvoiceRow => ({ key: Math.max(0, ...rows.map((r) => r.key)) + 1, contactName: '', invoiceNumber: '', invoiceDate: '', dueDate: '', total: '', vat: '', open: '' });

/** As the service: more than this is no amount, and the sums stay exact. */
const MAX_CENTS = 1e13;

/** Cents of a typed amount; 0 when empty, null when it is no amount. */
export function centsOf(text: string): Cents | null {
  if (!text.trim()) return 0;
  try {
    const cents = parseEuro(text);
    return Math.abs(cents) <= MAX_CENTS ? cents : null;
  } catch (e) {
    if (e instanceof MoneyError) return null;
    throw e;
  }
}

/** Debit positive; null when one of the two is no amount. */
export function balanceOf(a: { debit: string; credit: string } | undefined): Cents | null {
  const debit = centsOf(a?.debit ?? '');
  const credit = centsOf(a?.credit ?? '');
  return debit === null || credit === null ? null : debit - credit;
}

export const startOf = (s: Pick<FlowState, 'startYear'>) => `${s.startYear}-01-01`;
const isBlank = ({ key: _key, ...fields }: InvoiceRow) => !Object.values(fields).some((v) => v.trim());
export const filledRows = (rows: readonly InvoiceRow[]) => rows.filter((r) => !isBlank(r));
/** Nothing typed as open amount means that all of it is open. */
const openOf = (r: InvoiceRow) => centsOf(r.open.trim() ? r.open : r.total);

/** What is typed for one side, and what is on debtors or creditors in the balance; both positive. */
export function sideTotals(s: FlowState, side: OpeningInvoiceSide, accounts: OpeningBalanceSetup['accounts']): { count: number; documentsCents: Cents; balanceCents: Cents } {
  const role = side === 'sales' ? 'debtors' : 'creditors';
  const amounts = filledRows(s[side]).map((r) => openOf(r) ?? 0);
  const balance = accounts.filter((a) => a.systemRole === role).reduce((sum, a) => sum + (balanceOf(s.amounts[a.id]) ?? 0), 0);
  return { count: amounts.length, documentsCents: amounts.reduce((a, b) => a + b, 0), balanceCents: balance === 0 || side === 'sales' ? balance : -balance };
}

export interface Problem extends Omit<OpeningProblem, 'step'> {
  step: Step;
}
const STEP_OF: Record<OpeningProblem['step'], Step> = { start: 1, balance: 1, sales: 2, purchases: 3 };
const rowKey = (side: OpeningInvoiceSide, r: InvoiceRow) => `${side}:${r.key}`;

/** `key` of an invoice becomes that of its row here, instead of its place in what was sent. */
export function toProblem(p: OpeningProblem, s: FlowState): Problem {
  const sent = /^(sales|purchases):(\d+)$/.exec(p.key ?? '');
  const side = sent?.[1] as OpeningInvoiceSide | undefined;
  const row = side && filledRows(s[side])[Number(sent![2])];
  return { step: STEP_OF[p.step], key: side && row ? rowKey(side, row) : p.key, message: p.message };
}
export const problemsOf = (problems: readonly Problem[], side: OpeningInvoiceSide, r: InvoiceRow) => problems.filter((p) => p.key === rowKey(side, r)).map((p) => p.message);

/** The input for the server, or what is not even an amount or a date. */
export function toInput(s: FlowState, accounts: OpeningBalanceSetup['accounts']): { input: OpeningBalanceInput; problems: Problem[] } {
  const problems: Problem[] = [];
  const amount = (step: Step, key: string, what: string, value: Cents | null): Cents => {
    if (value === null) problems.push({ step, key, message: `${what} is geen geldig bedrag. Gebruik bijvoorbeeld 1.234,56.` });
    return value ?? 0;
  };
  const invoices = (side: OpeningInvoiceSide, step: Step) =>
    filledRows(s[side]).map((r) => {
      const key = rowKey(side, r);
      const name = `factuur ${r.invoiceNumber || '(zonder nummer)'}`;
      if (!r.invoiceDate) problems.push({ step, key, message: `Vul de factuurdatum van ${name} in.` });
      const totalCents = amount(step, key, `Het totaal van ${name}`, centsOf(r.total));
      return {
        contactName: r.contactName, invoiceNumber: r.invoiceNumber, invoiceDate: r.invoiceDate, dueDate: r.dueDate || null, totalCents,
        vatCents: amount(step, key, `De btw van ${name}`, centsOf(r.vat)),
        openCents: r.open.trim() ? amount(step, key, `Het openstaande bedrag van ${name}`, centsOf(r.open)) : totalCents,
      };
    });
  const input: OpeningBalanceInput = {
    startYear: s.startYear,
    balances: accounts.map((a) => ({ ledgerAccountId: a.id, amountCents: amount(1, a.id, `${a.code} ${a.name}`, balanceOf(s.amounts[a.id])) })).filter((b) => b.amountCents !== 0),
    sales: invoices('sales', 2),
    purchases: invoices('purchases', 3),
  };
  return { input, problems };
}

// ===== Kept in the tab, so a reload or a look at another page loses nothing =====

const VERSION = 1;
const storageKey = (administrationId: string) => `daelder:beginbalans:${administrationId}`;

export function loadState(administrationId: string): FlowState | null {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey(administrationId)) ?? 'null') as { version: number; state: FlowState } | null;
    return saved?.version === VERSION ? saved.state : null;
  } catch {
    return null;
  }
}

/** Null forgets it. */
export function saveState(administrationId: string, state: FlowState | null): void {
  try {
    if (state) window.sessionStorage.setItem(storageKey(administrationId), JSON.stringify({ version: VERSION, state }));
    else window.sessionStorage.removeItem(storageKey(administrationId));
  } catch {
    // Storage is full or off: the page itself still has everything.
  }
}
