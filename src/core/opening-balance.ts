import { type AccountType, type SystemRole } from './ledger-chart';
import { type Cents, divRoundHalfAwayFromZero, sumCents } from './money';
import { formatInvoiceNumber, validateNumberFormat } from './sales-invoice';
import { VAT_ACCOUNT_ROLES } from './vat-period';

/**
 * The start with an opening balance (B198): the balance sheet of 31 December, typed over, becomes one journal entry on
 * 1 January. Open invoices are part of the balances of debtors and creditors, so they only split those lines.
 * Amounts are signed cents: debit positive.
 */

export class OpeningBalanceError extends Error {}

export interface OpeningAccount {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  systemRole: SystemRole | null;
  closesAtYearEnd: boolean;
}

export interface OpeningAmount {
  accountId: string;
  amountCents: Cents;
}

export interface OpeningItem {
  ref: string;
  side: 'debtors' | 'creditors';
  description: string;
  /** Including VAT. */
  totalCents: Cents;
  /** What is still to be received or paid; positive. */
  openCents: Cents;
}

/**
 * The VAT in what is still open of an invoice: pro rata, because a payment is not split over VAT rates. An estimate for
 * the warning about the cash accounting scheme (B202), never booked.
 */
export function openVatCents(i: { vatCents: Cents; totalCents: Cents; openCents: Cents }): Cents {
  if (i.totalCents <= 0) return 0;
  return Number(divRoundHalfAwayFromZero(BigInt(i.vatCents) * BigInt(i.openCents), BigInt(i.totalCents)));
}

export interface OpeningLine extends OpeningAmount {
  description: string | null;
  /** The open item this line belongs to. */
  ref: string | null;
}

/** Why an account cannot have an opening balance; null when it can. */
export function openingAccountRefusal(a: OpeningAccount, o: { withVat: boolean; equityName: string }): string | null {
  if (a.type === 'revenue' || a.type === 'expense' || a.closesAtYearEnd) return `${a.code} ${a.name} begint elk jaar op 0. Tel het bedrag van eerdere jaren op bij ${o.equityName}.`;
  if (!VAT_ACCOUNT_ROLES.has(a.systemRole)) return null;
  if (!o.withVat) return `Deze administratie doet geen btw-aangifte, dus ${a.code} ${a.name} wordt niet gebruikt.`;
  // On these two accounts it would end up in the first return, which has only the VAT of its own quarter (B38).
  if (a.systemRole !== 'vat_settlement') return `Zet btw van vóór de start op Btw-afdracht en niet op ${a.code} ${a.name}: anders komt die in je eerste aangifte.`;
  return null;
}

const ROLE = { debtors: 'debtors', creditors: 'creditors' } as const;
const SIDES = ['debtors', 'creditors'] as const;
/** Debtors are debit, creditors credit. */
const signed = (i: OpeningItem): Cents => (i.side === 'debtors' ? i.openCents : -i.openCents);

export interface OpeningSide {
  balanceCents: Cents;
  documentsCents: Cents;
  /** What stays on the account without a document (B53). */
  restCents: Cents;
}

export interface OpeningCheck {
  debitCents: Cents;
  creditCents: Cents;
  /** Debit minus credit; 0 when the balance sheet balances. */
  differenceCents: Cents;
  debtors: OpeningSide;
  creditors: OpeningSide;
}

export function checkOpening(balances: readonly OpeningAmount[], accounts: readonly OpeningAccount[], items: readonly OpeningItem[]): OpeningCheck {
  const roleOf = new Map(accounts.map((a) => [a.id, a.systemRole]));
  const side = (s: 'debtors' | 'creditors'): OpeningSide => {
    const balanceCents = sumCents(balances.filter((b) => roleOf.get(b.accountId) === ROLE[s]).map((b) => b.amountCents));
    const documentsCents = sumCents(items.filter((i) => i.side === s).map(signed));
    return { balanceCents, documentsCents, restCents: sumCents([balanceCents, -documentsCents]) };
  };
  const debitCents = sumCents(balances.filter((b) => b.amountCents > 0).map((b) => b.amountCents));
  const creditCents = sumCents(balances.filter((b) => b.amountCents < 0).map((b) => -b.amountCents));
  return { debitCents, creditCents, differenceCents: sumCents([debitCents, -creditCents]), debtors: side('debtors'), creditors: side('creditors') };
}

/** The lines of the opening entry, by account code. */
export function buildOpeningLines(balances: readonly OpeningAmount[], accounts: readonly OpeningAccount[], items: readonly OpeningItem[]): OpeningLine[] {
  const amounts = new Map<string, Cents>();
  for (const b of balances) {
    if (amounts.has(b.accountId)) throw new OpeningBalanceError('Een rekening staat twee keer in de beginbalans.');
    amounts.set(b.accountId, b.amountCents);
  }
  if (sumCents([...amounts.values()]) !== 0) throw new OpeningBalanceError('De beginbalans is niet in evenwicht.');
  for (const i of items) {
    if (i.openCents <= 0 || i.openCents > i.totalCents) throw new OpeningBalanceError(`Het openstaande bedrag van ${i.description} is meer dan 0 en hoogstens het totaal van de factuur.`);
  }
  const lines: OpeningLine[] = [];
  const sorted = [...accounts].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  for (const a of sorted) {
    const own = SIDES.filter((s) => a.systemRole === ROLE[s]).flatMap((s) => items.filter((i) => i.side === s));
    for (const i of own) lines.push({ accountId: a.id, amountCents: signed(i), description: i.description, ref: i.ref });
    const rest = sumCents([amounts.get(a.id) ?? 0, ...own.map((i) => -signed(i))]);
    if (rest !== 0) lines.push({ accountId: a.id, amountCents: rest, description: null, ref: null });
  }
  if (lines.length === 0) throw new OpeningBalanceError('De beginbalans is leeg.');
  return lines;
}

export interface NumberingSuggestion {
  last: string;
  /** Null when Daelder has no format for numbers like this. */
  format: string | null;
  nextValue: number | null;
  nextNumber: string | null;
}

const compare = new Intl.Collator('nl', { numeric: true }).compare;

/** How the numbering of the previous software goes on, from the last of its invoices that we know. */
export function continueNumbering(invoices: readonly { number: string; date: string }[], startDate: string): NumberingSuggestion | null {
  const last = [...invoices].sort((a, b) => (a.date === b.date ? compare(a.number, b.number) : a.date < b.date ? -1 : 1)).at(-1);
  if (!last) return null;
  const none: NumberingSuggestion = { last: last.number, format: null, nextValue: null, nextNumber: null };
  const year = last.date.slice(0, 4);
  const at = last.number.indexOf(year);
  const [before, after] = at === -1 ? ['', last.number] : [last.number.slice(0, at), last.number.slice(at + 4)];
  const counter = /^(.*?)(\d+)$/.exec(after);
  if (!counter || /\d/.test(before)) return none;
  const digits = counter[2]!;
  const nextValue = at === -1 ? Number(digits) + 1 : 1;
  const width = Math.max(digits.length, String(nextValue).length);
  const format = `${before}${at === -1 ? '' : '{jjjj}'}${counter[1]}{${'n'.repeat(width)}}`;
  if (validateNumberFormat(format) !== null) return none;
  return { last: last.number, format, nextValue, nextNumber: formatInvoiceNumber(format, startDate, nextValue) };
}

/**
 * Where a number stands in our own numbering: its series (invoiceSeriesKey) and value. Null when the format never gives
 * this number. `startYear` gives the century of {jj}.
 */
export function positionInNumbering(format: string, number: string, startYear: number): { seriesKey: string; value: number } | null {
  // Such a format gives no number at all, and other characters could mean something in the pattern below.
  if (validateNumberFormat(format) !== null) return null;
  const tokens: string[] = [];
  const pattern = format.replace(/\{(jjjj|jj|n+)\}|[^{}]/g, (part: string, token?: string) => {
    if (!token) return part.replace(/[.\-/]/g, '\\$&');
    tokens.push(token);
    return token === 'jjjj' ? '(\\d{4})' : token === 'jj' ? '(\\d{2})' : `(\\d{${token.length},15})`;
  });
  const found = new RegExp(`^${pattern}$`).exec(number)?.slice(1);
  if (!found) return null;
  const at = tokens.findIndex((t) => t.startsWith('j'));
  const year = at === -1 ? null : `${String(startYear).slice(0, 4 - tokens[at]!.length)}${found[at]!}`;
  const value = Number(found[tokens.findIndex((t) => t.startsWith('n'))]!);
  // Back again: the counter has no other zeros in front than our own, and every year in the number is the same one.
  if (value < 1 || formatInvoiceNumber(format, `${year ?? startYear}-01-01`, value) !== number) return null;
  return { seriesKey: year ?? 'all', value };
}
