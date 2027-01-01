import { containsDocumentNumber, namesMatch } from './bank-matching';
import { normalizeIban } from './bank-statement';
import { type Cents, formatEuro } from './money';
import { type PurchaseWarning, normalizeCompanyName } from './purchase';
import { formatDateNl, quarterName } from './sales-invoice';
import { shiftDate } from './vat-closing';

/**
 * Recognizing the same purchase document entered twice, for example as pdf and as photo (B71). Two
 * levels: the same invoice number is a duplicate that booking asks to confirm; the same date and
 * total is only a hint. Always per supplier: different suppliers may use the same number.
 */

export interface DuplicateCandidate {
  id: string;
  status: 'draft' | 'booked' | 'reversed';
  invoiceNumber: string | null;
  invoiceDate: string | null;
  currency: string;
  /** Total payable in euro; null while incomplete. */
  totalCents: Cents | null;
  /** Total in the document currency; null for a euro document. */
  totalForeignCents: Cents | null;
}

export interface DuplicateMatch {
  kind: 'number' | 'date_and_amount';
  document: DuplicateCandidate;
}

/** "vh 2026-0042" -> "VH20260042". Leading zeros stay. Null when nothing is left to compare. */
export function normalizeInvoiceNumber(number: string | null): string | null {
  const n = (number ?? '').normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
  return n === '' ? null : n;
}

/** The total in the currency of the document. */
const statedTotal = (d: DuplicateCandidate) => (d.currency === 'EUR' ? d.totalCents : d.totalForeignCents);

/** The documents among `others` (of the same supplier) that may be the same document as `doc`, matches on number first. */
export function findPurchaseDuplicates(doc: DuplicateCandidate, others: readonly DuplicateCandidate[]): DuplicateMatch[] {
  const number = normalizeInvoiceNumber(doc.invoiceNumber);
  const total = statedTotal(doc);
  const matches: DuplicateMatch[] = [];
  for (const o of others) {
    if (o.id === doc.id || o.status === 'reversed') continue;
    const otherTotal = statedTotal(o);
    // An invoice and its credit note have opposite signs and are never each other's duplicate.
    if (total && otherTotal && Math.sign(total) !== Math.sign(otherTotal)) continue;
    if (number !== null && number === normalizeInvoiceNumber(o.invoiceNumber)) matches.push({ kind: 'number', document: o });
    else if (total && total === otherTotal && doc.currency === o.currency && doc.invoiceDate !== null && doc.invoiceDate === o.invoiceDate) {
      matches.push({ kind: 'date_and_amount', document: o });
    }
  }
  return [...matches.filter((m) => m.kind === 'number'), ...matches.filter((m) => m.kind === 'date_and_amount')];
}

export function duplicateWarning({ kind, document: d }: DuplicateMatch): PurchaseWarning {
  const other = d.status === 'draft' ? 'ander concept' : 'ander geboekt stuk';
  if (kind === 'number') {
    const facts = [d.invoiceDate ? formatDateNl(d.invoiceDate) : null, d.totalCents !== null ? formatEuro(d.totalCents) : null].filter(Boolean).join(', ');
    return {
      code: 'duplicate_invoice_number',
      message: `Factuurnummer ${d.invoiceNumber} van deze leverancier staat ook op een ${other}${facts ? ` (${facts})` : ''}.`,
      purchaseDocumentId: d.id,
    };
  }
  return {
    code: 'duplicate_date_amount',
    message: `Een ${other} van deze leverancier heeft dezelfde datum en hetzelfde bedrag (${d.invoiceNumber ? `factuurnummer ${d.invoiceNumber}` : 'zonder factuurnummer'}). Controleer of het niet hetzelfde stuk is.`,
    purchaseDocumentId: d.id,
  };
}

/**
 * A bank payment that was already booked as costs, by a booking rule or directly, before its document
 * came in. Booking the document as well would count the costs and the VAT twice.
 */
export interface DirectPayment {
  id: string;
  bookingDate: string;
  /** From the bank: negative is paid. */
  amountCents: Cents;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  /** Description and payment references together. */
  text: string;
  /** VAT that the booking of the payment deducted. */
  vatCents: Cents;
}

export interface PaidDocument {
  invoiceNumber: string | null;
  invoiceDate: string | null;
  /** The date read from the document, when it is in a closed period: the document then needs a later date to be booked. */
  closedDate?: string | null;
  dueDate: string | null;
  /** Total payable in euro; null while incomplete. */
  totalCents: Cents | null;
  supplierName: string | null;
  supplierIbans: readonly string[];
}

/** A payment may come some days before the document, for example for an online order. */
const DAYS_BEFORE = 7;
const DAYS_AFTER_DUE = 30;
/** With the document number in the text, a late payment still counts. */
const DAYS_AFTER_WITH_NUMBER = 365;

/** The booking dates to look at for a document of this date. */
export function directPaymentWindow(invoiceDate: string): { from: string; to: string } {
  return { from: shiftDate(invoiceDate, -DAYS_BEFORE), to: shiftDate(invoiceDate, DAYS_AFTER_WITH_NUMBER) };
}

/**
 * The payment that most likely paid this document, or null. Two of these three must agree: document
 * number, exact amount, supplier (IBAN or name). Without the number the payment must also be close
 * in date, so that another month of a subscription does not count.
 */
export function findDirectPayment<P extends DirectPayment>(doc: PaidDocument, payments: readonly P[]): P | null {
  if (!doc.invoiceDate || doc.totalCents === 0) return null;
  const windows = [doc.invoiceDate, ...(doc.closedDate ? [doc.closedDate] : [])].map((date) => ({
    ...directPaymentWindow(date),
    lastWithoutNumber: shiftDate(doc.dueDate && doc.dueDate > date ? doc.dueDate : date, DAYS_AFTER_DUE),
  }));
  const ibans = new Set(doc.supplierIbans.map(normalizeIban));
  const supplierName = normalizeCompanyName(doc.supplierName ?? '');
  const hits = payments.flatMap((p) => {
    if (doc.totalCents !== null && Math.sign(p.amountCents) === Math.sign(doc.totalCents)) return [];
    const number = doc.invoiceNumber !== null && containsDocumentNumber(p.text, doc.invoiceNumber);
    const amount = doc.totalCents !== null && p.amountCents === -doc.totalCents;
    const iban = normalizeIban(p.counterpartyIban);
    const supplier = (iban !== null && ibans.has(iban)) || namesMatch(normalizeCompanyName(p.counterpartyName ?? ''), supplierName);
    if (Number(number) + Number(amount) + Number(supplier) < 2) return [];
    if (!windows.some((w) => p.bookingDate >= w.from && p.bookingDate <= (number ? w.to : w.lastWithoutNumber))) return [];
    return [{ p, number }];
  });
  hits.sort((a, b) => Number(b.number) - Number(a.number) || (a.p.bookingDate < b.p.bookingDate ? -1 : a.p.bookingDate > b.p.bookingDate ? 1 : a.p.id < b.p.id ? -1 : 1));
  return hits[0]?.p ?? null;
}

/** B21: above this VAT amount a manual entry gives the message about a suppletion. */
const SUPPLETION_THRESHOLD_CENTS = 100000;

/** Added to the advice for a manual entry of which the VAT corrects a closed return (B250). */
const correcting = (corrects: { year: number; quarter: number } | null | undefined) => (corrects ? `, met ${quarterName(corrects)} als het kwartaal dat ze verbetert` : '');

/**
 * What to do depends on whether the document is booked too, and whether the payment can still be reversed. Closed is a
 * period that takes no booking and no correction either: a closed year, or a quarter without a return closed in the
 * app. `corrects`: the closed quarter that the manual entry has to correct: that of the document, or that of the
 * payment when the manual entry comes in a later period.
 * If not, the document is booked and a manual entry takes out what the bank booking already counted: a
 * document kept as a draft would block closing its quarter and year (B32, B71). Without VAT returns there are
 * only closed years, and the text does not mention VAT.
 */
export function directPaymentWarning(
  p: DirectPayment,
  { booked, periodClosed, documentPeriodClosed, withVat = true, belgian = false, corrects }: { booked: boolean; periodClosed: boolean; documentPeriodClosed: boolean; withVat?: boolean; belgian?: boolean; corrects?: { year: number; quarter: number } | null },
): PurchaseWarning {
  const advice: string[] = [];
  const openPeriod = !withVat ? 'een open jaar' : belgian ? 'een open periode' : 'een open kwartaal';
  if (booked) advice.push(`De kosten${withVat ? ' en de btw' : ''} tellen nu dubbel.`);
  if (!periodClosed) {
    if (booked) advice.push('Boek die bankboeking tegen en koppel de transactie aan dit stuk.');
    else if (documentPeriodClosed) advice.push(`Dit stuk valt in een afgesloten periode. Geef dit stuk een datum in ${openPeriod}, boek die bankboeking tegen, boek dan dit stuk en koppel de transactie eraan.`);
    else advice.push('Boek die bankboeking eerst tegen, boek dan dit stuk en koppel de transactie eraan.');
  } else {
    advice.push('De bankboeking valt in een afgesloten periode en kan niet meer worden tegengeboekt.');
    if (!booked) {
      advice.push(documentPeriodClosed ? `Geef dit stuk een datum in ${openPeriod} en boek het toch; een concept houdt een latere afsluiting tegen.` : 'Boek dit stuk toch; een concept houdt een latere afsluiting tegen.');
    }
    advice.push(
      `Haal het dubbele deel er ${booked ? '' : 'daarna '}weer uit met een memoriaalboeking ${booked && documentPeriodClosed ? `in ${openPeriod}` : 'op de datum van dit stuk'}${correcting(corrects)}: ` +
        `de regels van de bankboeking met omgekeerde bedragen${withVat ? ' en dezelfde btw-codes' : ''}, en Crediteuren bij dit stuk in plaats van de bankrekening.`,
    );
    // A manual entry that names the quarter it corrects does not give that message, nor does a Belgian one (BE116).
    if (!belgian && Math.abs(p.vatCents) > SUPPLETION_THRESHOLD_CENTS && !(booked && documentPeriodClosed) && !corrects) {
      advice.push('De melding over een suppletie die je dan krijgt, geldt hier niet: de btw van dit stuk en van de memoriaalboeking vallen in hetzelfde kwartaal tegen elkaar weg.');
    }
  }
  return {
    code: 'payment_booked_directly',
    message: `De banktransactie van ${formatDateNl(p.bookingDate)} van ${formatEuro(Math.abs(p.amountCents))}${p.counterpartyName ? ` (${p.counterpartyName})` : ''} is al rechtstreeks als kosten geboekt en lijkt bij dit stuk te horen. ${advice.join(' ')}`,
    bankTransactionId: p.id,
  };
}

/** A customer often pays an invoice that is made later, so the receipt may be a month older. */
const DAYS_BEFORE_INVOICE = 31;

export interface PaidInvoice {
  invoiceDate: string;
  dueDate: string;
  totalCents: Cents;
  customerName: string;
  customerIbans: readonly string[];
}

/** The booking dates to look at for a sales invoice that is about to become final. */
export function directReceiptWindow(invoice: Pick<PaidInvoice, 'invoiceDate' | 'dueDate'>): { from: string; to: string } {
  return { from: shiftDate(invoice.invoiceDate, -DAYS_BEFORE_INVOICE), to: shiftDate(invoice.dueDate, DAYS_AFTER_DUE) };
}

/**
 * The receipt that most likely paid this invoice and is already booked as revenue, or null (B123). The invoice
 * has no number yet, so both the exact amount and the customer (IBAN or name) must agree. The one closest to
 * the invoice date comes first.
 */
export function findDirectReceipt<P extends DirectPayment>(invoice: PaidInvoice, receipts: readonly P[]): P | null {
  const { from, to } = directReceiptWindow(invoice);
  const ibans = new Set(invoice.customerIbans.map(normalizeIban));
  const name = normalizeCompanyName(invoice.customerName);
  const hits = receipts.filter((r) => {
    if (r.amountCents <= 0 || r.amountCents !== invoice.totalCents || r.bookingDate < from || r.bookingDate > to) return false;
    const iban = normalizeIban(r.counterpartyIban);
    return (iban !== null && ibans.has(iban)) || namesMatch(normalizeCompanyName(r.counterpartyName ?? ''), name);
  });
  const distance = (r: P) => Math.abs(Date.parse(r.bookingDate) - Date.parse(invoice.invoiceDate));
  hits.sort((a, b) => distance(a) - distance(b) || (a.id < b.id ? -1 : 1));
  return hits[0] ?? null;
}

/** What to do before the invoice becomes final, or after it when the receipt is in a closed period. `corrects`: the closed quarter that the invoice and so the manual entry corrects (B250). */
export function directReceiptMessage(r: DirectPayment, { periodClosed, withVat, belgian = false, corrects }: { periodClosed: boolean; withVat: boolean; belgian?: boolean; corrects?: { year: number; quarter: number } | null }): string {
  const both = `de omzet${withVat ? ' en de btw' : ''}`;
  const advice = periodClosed
    ? [
        `De bankboeking valt in een afgesloten periode en kan niet meer worden tegengeboekt. Maak de factuur toch definitief en haal ${both} die dan dubbel tellen er daarna weer uit met een memoriaalboeking op de factuurdatum${correcting(corrects)}: ` +
          `de regels van de bankboeking met omgekeerde bedragen${withVat ? ' en dezelfde btw-codes' : ''}, en Debiteuren bij deze factuur in plaats van de bankrekening.`,
        ...(withVat && !belgian && !corrects && Math.abs(r.vatCents) > SUPPLETION_THRESHOLD_CENTS ? ['De melding over een suppletie die je dan krijgt, geldt hier niet: de btw van de factuur en van de memoriaalboeking vallen in hetzelfde kwartaal tegen elkaar weg.'] : []),
      ]
    : [`Boek die bankboeking eerst tegen, maak dan de factuur definitief en koppel de transactie eraan. Anders tellen ${both} dubbel.`];
  return `De ontvangst van ${formatDateNl(r.bookingDate)} van ${formatEuro(r.amountCents)}${r.counterpartyName ? ` (${r.counterpartyName})` : ''} is al rechtstreeks als omzet geboekt en lijkt bij deze factuur te horen. ${advice.join(' ')}`;
}
