import { type Reading, decimalToCents, normalizeCompanyName } from './purchase';
import { isIsoDate } from './sales-invoice';
import { type XmlElement, XmlError, child, children, parseXml, textAt } from './xml';

/**
 * Reading an e-invoice (UBL 2.1 Invoice or CreditNote, as in NLCIUS and Peppol BIS Billing 3.0). Everything comes
 * from its own field, so nothing is guessed: what is missing or contradicts itself stays open.
 */

export class UblError extends Error {}

/** Whose books these are: their own details are never those of the supplier. */
export interface Buyer {
  names: readonly string[];
  vatId: string | null;
  kvkNumber: string | null;
  iban: string | null;
  postalCode: string | null;
}

/** The scheme of a KVK number in a UBL file: from the ISO 6523 ICD list, and as older Dutch files write it. */
const KVK_SCHEMES = new Set(['0106', 'NL:KVK']);
const MAX_DESCRIPTION = 80;
/** Elements and attributes: enough for an invoice of thousands of lines. */
const MAX_PARTS = 250_000;

function decode(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const declared = /encoding=["']([\w-]+)["']/i.exec(head)?.[1]?.toLowerCase();
  const latin = declared === 'iso-8859-1' || declared === 'windows-1252' || declared === 'latin1';
  return new TextDecoder(latin ? 'windows-1252' : 'utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
}

function invoiceOf(bytes: Uint8Array): XmlElement {
  let root: XmlElement;
  try {
    root = parseXml(decode(bytes), MAX_PARTS);
  } catch (e) {
    if (e instanceof XmlError || e instanceof TypeError) throw new UblError('Het xml-bestand is niet te lezen');
    throw e;
  }
  // Peppol sends the invoice in an envelope.
  const doc = root.name === 'StandardBusinessDocument' ? root.children.find((c) => c.name === 'Invoice' || c.name === 'CreditNote') : root;
  if (!doc || (doc.name !== 'Invoice' && doc.name !== 'CreditNote') || !child(doc, 'AccountingSupplierParty') || !child(doc, 'LegalMonetaryTotal')) {
    throw new UblError('Het xml-bestand is geen e-factuur (UBL)');
  }
  return doc;
}

export function isUblInvoice(bytes: Uint8Array): boolean {
  try {
    invoiceOf(bytes);
    return true;
  } catch (e) {
    if (e instanceof UblError) return false;
    throw e;
  }
}

/** "121.0" or "121.000" as "121.00"; null for anything that is not an exact amount in cents. */
function decimal(text: string | null): string | null {
  const m = /^([+-]?)(\d{1,11})(?:\.(\d{1,2})0*)?$/.exec(text ?? '');
  return m ? `${m[1] === '-' ? '-' : ''}${m[2]}.${(m[3] ?? '').padEnd(2, '0')}` : null;
}

const percent = (text: string | null) => /^\d{1,3}(?:\.\d{1,2})?(?=0*$)/.exec(text ?? '')?.[0].replace(/\.0+$/, '') ?? null;
const date = (text: string | null) => (text && isIsoDate(text.slice(0, 10)) ? text.slice(0, 10) : null);
const compact = (s: string | null) => s?.toUpperCase().replace(/[^A-Z0-9]/g, '') || null;
const negate = (s: string) => (s.startsWith('-') ? s.slice(1) : `-${s}`);

interface Subtotal { base: string; vat: string; category: string; rate: string }

/** The VAT per rate in the currency of the invoice; null when a part cannot be read. */
function subtotalsOf(doc: XmlElement, currency: string): Subtotal[] | null {
  const total = children(doc, 'TaxTotal').find((t) => {
    const parts = children(t, 'TaxSubtotal');
    return parts.length > 0 && (child(t, 'TaxAmount') ?? child(parts[0], 'TaxAmount'))?.attributes.currencyID === currency;
  });
  const out: Subtotal[] = [];
  for (const s of children(total, 'TaxSubtotal')) {
    const base = decimal(textAt(s, 'TaxableAmount'));
    const vat = decimal(textAt(s, 'TaxAmount'));
    const category = textAt(s, 'TaxCategory', 'ID') ?? '';
    const stated = percent(textAt(s, 'TaxCategory', 'Percent') ?? textAt(s, 'Percent'));
    const rate = stated ?? (vat !== null && decimalToCents(vat) === 0 ? '0' : null);
    if (base === null || vat === null || rate === null) return null;
    if (decimalToCents(base) !== 0 || decimalToCents(vat) !== 0) out.push({ base, vat, category, rate });
  }
  return out;
}

function treatmentOf(subtotals: readonly Subtotal[], vatId: string | null, country: string | null): Reading['vat_treatment'] | null {
  const reverse = subtotals.filter((s) => s.category === 'AE').length;
  const community = subtotals.filter((s) => s.category === 'K').length;
  if (reverse + community > 0) {
    // One treatment for the whole document: a mix is for the user to split.
    if (reverse === subtotals.length) return 'reverse_charge';
    return community === subtotals.length ? 'intra_community' : null;
  }
  if (subtotals.every((s) => decimalToCents(s.vat) === 0)) return 'none';
  // The VAT id says whose VAT it is; without one the country of the supplier does.
  return (vatId?.slice(0, 2) ?? country ?? 'NL') === 'NL' ? 'charged' : 'foreign_vat';
}

function describe(doc: XmlElement): string {
  const lines = children(doc, `${doc.name}Line`);
  const first = (textAt(lines[0], 'Item', 'Name') ?? textAt(lines[0], 'Item', 'Description') ?? '').replace(/\s+/g, ' ');
  if (!first) return '';
  const more = lines.length - 1;
  const rest = more > 0 ? ` en ${more} andere ${more === 1 ? 'regel' : 'regels'}` : '';
  return first.slice(0, MAX_DESCRIPTION - rest.length) + rest;
}

/** Many e-invoices have the pdf inside: the picture for the user, the fields for the app. */
function pdfOf(doc: XmlElement): Uint8Array<ArrayBuffer> | null {
  for (const ref of children(doc, 'AdditionalDocumentReference')) {
    const file = child(ref, 'Attachment', 'EmbeddedDocumentBinaryObject');
    if (file?.attributes.mimeCode?.toLowerCase() !== 'application/pdf') continue;
    let binary: string;
    try {
      binary = atob(file.text.replace(/\s+/g, ''));
    } catch {
      continue;
    }
    if (binary.startsWith('%PDF-')) return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  }
  return null;
}

export function readUbl(bytes: Uint8Array, buyer: Buyer): { answer: Reading; pdf: Uint8Array<ArrayBuffer> | null } {
  const doc = invoiceOf(bytes);
  const party = child(doc, 'AccountingSupplierParty', 'Party');
  const notMine = (value: string | null, mine: string | null) => (value !== null && value === compact(mine) ? null : value);

  const taxId = children(party, 'PartyTaxScheme').find((t) => textAt(t, 'TaxScheme', 'ID') === 'VAT');
  const vatId = notMine(compact(textAt(taxId, 'CompanyID')), buyer.vatId);
  const legalId = child(party, 'PartyLegalEntity', 'CompanyID');
  const kvk = legalId && KVK_SCHEMES.has(legalId.attributes.schemeID ?? '') && /^\d{8}$/.test(legalId.text.trim()) ? legalId.text.trim() : null;
  const country = /^[A-Z]{2}$/.exec(textAt(party, 'PostalAddress', 'Country', 'IdentificationCode') ?? '')?.[0] ?? null;
  const name = textAt(party, 'PartyName', 'Name') ?? textAt(party, 'PartyLegalEntity', 'RegistrationName');
  const mine = (name !== null && buyer.names.some((n) => sameName(n, name))) || (vatId === null && taxId !== undefined && textAt(taxId, 'CompanyID') !== null);

  const currency = /^[A-Z]{3}$/.exec(textAt(doc, 'DocumentCurrencyCode') ?? '')?.[0] ?? 'EUR';
  const monetary = child(doc, 'LegalMonetaryTotal');
  let total = decimal(textAt(monetary, 'TaxInclusiveAmount'));
  const payable = decimal(textAt(monetary, 'PayableAmount'));
  const prepaid = decimal(textAt(monetary, 'PrepaidAmount'));
  let subtotals = subtotalsOf(doc, currency) ?? [];
  let treatment = subtotals.length > 0 ? treatmentOf(subtotals, vatId, country) : null;

  let credit = doc.name === 'CreditNote' || textAt(doc, 'InvoiceTypeCode') === '381';
  if (total !== null && decimalToCents(total) < 0) {
    // An invoice below zero is a credit note. A credit note below zero is not clear enough to choose for the user.
    if (credit) treatment = null;
    else {
      credit = true;
      total = negate(total);
      subtotals = subtotals.map((s) => ({ ...s, base: negate(s.base), vat: negate(s.vat) }));
    }
  }
  const rounding = decimal(textAt(monetary, 'PayableRoundingAmount')) ?? '0.00';
  // Paid in full means that the money is already on its way, not that an earlier invoice is settled.
  const settled = total !== null && prepaid !== null && payable !== null && decimalToCents(prepaid) > 0 && decimalToCents(payable) > 0;
  // Something else was taken off as well, such as withholding tax.
  const unexplained = settled && decimalToCents(total!) - decimalToCents(prepaid!) + decimalToCents(rounding) !== decimalToCents(payable!);
  const otherCurrency = ['TaxInclusiveAmount', 'PayableAmount'].some((n) => (child(monetary, n)?.attributes.currencyID ?? currency) !== currency);
  // `mine`: a sales invoice of the user, so there is nothing to deduct.
  if (treatment === null || total === null || mine || unexplained || otherCurrency) {
    total = null;
    treatment = 'charged';
    subtotals = [];
  }

  const issued = date(textAt(doc, 'IssueDate'));
  const customer = child(doc, 'AccountingCustomerParty', 'Party');
  const customerName = textAt(customer, 'PartyName', 'Name') ?? textAt(customer, 'PartyLegalEntity', 'RegistrationName');

  return {
    answer: {
      document_type: credit ? 'credit_note' : 'invoice',
      supplier: { name: mine ? null : name, vat_id: vatId, kvk_number: notMine(kvk, buyer.kvkNumber), country_code: country, iban: notMine(compact(textAt(doc, 'PaymentMeans', 'PayeeFinancialAccount', 'ID')), buyer.iban) },
      invoice_number: textAt(doc, 'ID'),
      invoice_date: issued,
      delivery_date: date(textAt(doc, 'Delivery', 'ActualDeliveryDate')),
      due_date: date(textAt(doc, 'DueDate') ?? textAt(doc, 'PaymentMeans', 'PaymentDueDate')),
      currency,
      total_amount: total,
      amount_due: settled && total !== null ? payable : null,
      vat_lines: subtotals.map((s) => ({ rate_percent: s.rate, base_amount: s.base, vat_amount: s.vat })),
      vat_treatment: treatment,
      supply_type: 'unknown',
      customer_details_on_document: customerName && child(customer, 'PostalAddress') ? true : null,
      description: describe(doc),
    },
    pdf: pdfOf(doc),
  };
}

const sameName = (a: string, b: string) => normalizeCompanyName(a) !== '' && normalizeCompanyName(a) === normalizeCompanyName(b);
