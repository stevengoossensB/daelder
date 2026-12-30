import { z } from 'zod';
import { EU_COUNTRIES } from '../eu';
import { type Cents, assertCents } from '../money';
import type { ParsedExtraction } from '../purchase';
import { XmlError, type XmlElement, child, children, parseXml, textAt } from '../xml';
import { isValidEnterpriseNumber, normalizeEnterpriseNumber, vatIdCountry } from './identifiers';

/**
 * Electronic invoices in UBL 2.1, as Peppol BIS Billing 3 sends them (docs/beslissingen-belgie.md BE29). The file
 * holds every field, so no AI reads it: the result is the same proposal basis as an extraction. What the file does not
 * settle becomes a note for the user, never a guess that goes unsaid.
 */

export class UblError extends Error {}

export const UBL_MODEL = 'ubl';
export const UBL_VERSION = 'ubl-be-2026-12-26';

const NAMESPACES: Record<string, string> = {
  Invoice: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
  CreditNote: 'urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2',
};
/** Far more than an invoice has. A small file full of empty elements would otherwise fill the memory. */
const MAX_ELEMENTS = 200_000;

const cents = z.number().int();
const text = z.string().nullable();
/** What is kept of a file, next to the file itself. */
export const storedUblSchema = z
  .object({
    source: z.literal('ubl'),
    creditNote: z.boolean(),
    supplier: z.object({ name: text, vatId: text, enterpriseNumber: text, countryCode: text, iban: text }).strict(),
    buyer: z.object({ name: text, vatId: text, enterpriseNumber: text, hasAddress: z.boolean() }).strict(),
    /** The buyer's own numbers did not match this administration when the file came in. */
    otherBuyer: z.boolean(),
    invoiceNumber: text,
    invoiceDate: z.string(),
    deliveryDate: text,
    dueDate: text,
    currency: z.string(),
    totalCents: cents,
    amountDueCents: cents,
    roundingCents: cents,
    vatLines: z.array(z.object({ category: text, rateBps: z.number().int(), baseCents: cents, vatCents: cents }).strict()),
    description: z.string(),
    /** The structured reference to pay with (BE92); missing in what was read before that. */
    paymentReference: z.string().nullable().optional(),
  })
  .strict();
export type StoredUbl = z.infer<typeof storedUblSchema>;

export interface ParsedUbl {
  invoice: Omit<StoredUbl, 'otherBuyer'>;
  /** The readable version in the file, when the sender added one. */
  pdf: { filename: string; bytes: Uint8Array } | null;
  /** What only the import of past sales invoices needs (BE55); not kept with a purchase document. */
  sale: {
    creditedNumber: string | null;
    reference: string | null;
    buyer: { countryCode: string | null; addressLine1: string | null; addressLine2: string | null; postalCode: string | null; city: string | null };
  };
}

/** Whether these bytes look like XML, so that they are read as an e-invoice or refused as one. */
export function looksLikeXml(bytes: Uint8Array): boolean {
  return /^(?:\u00ef\u00bb\u00bf)?\s*<[?!A-Za-z]/.test(String.fromCharCode(...bytes.subarray(0, 200)));
}

function amount(el: XmlElement | undefined, label: string, currency: string): Cents {
  const raw = el?.text.trim() ?? '';
  // Two decimals at most (BR-DEC); more is only accepted when it is zeros.
  const m = /^(-?)(\d{1,13})(?:\.(\d{1,2})0*)?$/.exec(raw);
  if (!m) throw new UblError(`${label} is geen geldig bedrag.`);
  if (el?.attributes.currencyID && el.attributes.currencyID !== currency) throw new UblError(`${label} staat in een andere valuta dan de factuur.`);
  const n = Number(BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0')));
  assertCents(n);
  return m[1] && n !== 0 ? -n : n;
}

function rate(raw: string | null): number {
  if (raw === null) return 0;
  const m = /^(\d{1,3})(?:\.(\d{1,2})0*)?$/.exec(raw);
  if (!m) throw new UblError('Een btw-tarief is geen geldig percentage.');
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

function date(raw: string | null, label: string): string | null {
  if (raw === null) return null;
  const d = raw.slice(0, 10);
  if (!z.iso.date().safeParse(d).success) throw new UblError(`${label} is geen geldige datum.`);
  return d;
}

const compact = (s: string | null) => s?.replace(/[\s.]/g, '').toUpperCase() || null;

function party(el: XmlElement | undefined) {
  const p = child(el, 'Party');
  const scheme = children(p, 'PartyTaxScheme').find((t) => (textAt(t, 'TaxScheme', 'ID') ?? 'VAT').toUpperCase() === 'VAT');
  const rawVat = compact(textAt(scheme, 'CompanyID'));
  const vatId = rawVat && /^[A-Z]{2}[0-9A-Z+*]{2,13}$/.test(rawVat) ? rawVat : null;
  const country = textAt(p, 'PostalAddress', 'Country', 'IdentificationCode')?.toUpperCase() ?? null;
  // A foreign number can pass the Belgian check by chance, so only numbers that say they are Belgian count.
  const ids = [child(p, 'PartyLegalEntity', 'CompanyID'), child(p, 'EndpointID'), ...children(p, 'PartyIdentification').map((i) => child(i, 'ID'))];
  const numbers = [vatId?.startsWith('BE') ? vatId : null, ...ids.map((i) => (i && (i.attributes.schemeID === '0208' || (i.name === 'CompanyID' && (country ?? 'BE') === 'BE')) ? i.text.trim() : null))];
  const enterpriseNumber = numbers.map((n) => (n ? normalizeEnterpriseNumber(n) : null)).find((n) => n && isValidEnterpriseNumber(n)) ?? null;
  return {
    name: (textAt(p, 'PartyLegalEntity', 'RegistrationName') ?? textAt(p, 'PartyName', 'Name'))?.slice(0, 200) ?? null,
    vatId,
    enterpriseNumber,
    countryCode: country && /^[A-Z]{2}$/.test(country) ? country : null,
    hasAddress: !!textAt(p, 'PostalAddress', 'StreetName') || !!textAt(p, 'PostalAddress', 'CityName'),
  };
}

function saleDetails(root: XmlElement): ParsedUbl['sale'] {
  const address = child(root, 'AccountingCustomerParty', 'Party', 'PostalAddress');
  const cut = (value: string | null, max: number) => value?.slice(0, max) ?? null;
  const country = textAt(address, 'Country', 'IdentificationCode')?.toUpperCase() ?? null;
  return {
    creditedNumber: cut(textAt(root, 'BillingReference', 'InvoiceDocumentReference', 'ID'), 100),
    reference: cut(textAt(root, 'BuyerReference') ?? textAt(root, 'OrderReference', 'ID'), 200),
    buyer: {
      countryCode: country && /^[A-Z]{2}$/.test(country) ? country : null,
      addressLine1: cut(textAt(address, 'StreetName'), 200),
      addressLine2: cut(textAt(address, 'AdditionalStreetName'), 200),
      postalCode: cut(textAt(address, 'PostalZone'), 20),
      city: cut(textAt(address, 'CityName'), 100),
    },
  };
}

function embeddedPdf(root: XmlElement): ParsedUbl['pdf'] {
  for (const ref of children(root, 'AdditionalDocumentReference')) {
    const el = child(ref, 'Attachment', 'EmbeddedDocumentBinaryObject');
    if (el?.attributes.mimeCode?.toLowerCase() !== 'application/pdf') continue;
    const base64 = el.text.replace(/\s/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) continue;
    const raw = atob(base64.length % 4 === 0 ? base64 : base64.replace(/=+$/, ''));
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    if (raw.startsWith('%PDF-')) return { filename: el.attributes.filename?.slice(0, 200) || 'factuur.pdf', bytes };
  }
  return null;
}

export function parseUbl(bytes: Uint8Array): ParsedUbl {
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new UblError('Het bestand is geen UTF-8. Vraag de leverancier om een geldige e-factuur.');
  }
  let elements = 0;
  for (let i = xml.indexOf('<'); i !== -1; i = xml.indexOf('<', i + 1)) if (++elements > MAX_ELEMENTS) throw new UblError('Het bestand is te groot voor een e-factuur.');
  let root: XmlElement;
  try {
    root = parseXml(xml);
  } catch (e) {
    if (e instanceof XmlError || e instanceof RangeError) throw new UblError(`Het XML-bestand is niet leesbaar: ${e.message}`);
    throw e;
  }
  // Peppol can deliver the invoice in its envelope.
  if (root.name === 'StandardBusinessDocument') root = root.children.find((c) => c.name in NAMESPACES) ?? root;
  const namespace = NAMESPACES[root.name];
  if (!namespace || !xml.includes(namespace)) throw new UblError('Dit XML-bestand is geen factuur of creditnota in UBL 2.1.');

  const creditNote = root.name === 'CreditNote';
  const type = textAt(root, creditNote ? 'CreditNoteTypeCode' : 'InvoiceTypeCode');
  // Self-billing turns buyer and seller around; an invoice of type 381 does not say which way the money goes.
  if (type && !(creditNote ? ['381', '396'] : ['380', '383', '384', '386', '393', '82', '326', '875', '876', '877']).includes(type)) throw new UblError(`Een e-factuur van het type ${type.slice(0, 10)} wordt niet ondersteund. Vul het stuk zelf in.`);

  const currency = textAt(root, 'DocumentCurrencyCode') ?? '';
  if (!/^[A-Z]{3}$/.test(currency)) throw new UblError('De valuta van de factuur ontbreekt.');
  const invoiceDate = date(textAt(root, 'IssueDate'), 'De factuurdatum');
  if (!invoiceDate) throw new UblError('De factuurdatum ontbreekt.');

  const totals = child(root, 'LegalMonetaryTotal');
  const optional = (name: string, label: string) => (child(totals, name) ? amount(child(totals, name), label, currency) : 0);
  const totalCents = amount(child(totals, 'TaxInclusiveAmount'), 'Het totaal inclusief btw', currency);
  const amountDueCents = amount(child(totals, 'PayableAmount'), 'Het te betalen bedrag', currency);
  const roundingCents = optional('PayableRoundingAmount', 'De afronding');

  // A second total repeats the VAT in the currency of the return, without the rates.
  const taxTotal = children(root, 'TaxTotal').find((t) => children(t, 'TaxSubtotal').length > 0);
  const vatLines = children(taxTotal, 'TaxSubtotal').map((s) => ({
    category: textAt(s, 'TaxCategory', 'ID')?.toUpperCase().slice(0, 10) ?? null,
    rateBps: rate(textAt(s, 'TaxCategory', 'Percent')),
    baseCents: amount(child(s, 'TaxableAmount'), 'Een btw-grondslag', currency),
    vatCents: amount(child(s, 'TaxAmount'), 'Een btw-bedrag', currency),
  }));
  if (vatLines.length === 0) throw new UblError('De btw-uitsplitsing ontbreekt.');
  if (creditNote && (totalCents < 0 || vatLines.some((l) => l.baseCents < 0))) throw new UblError('Deze creditnota heeft negatieve bedragen: het is niet duidelijk wie wat krijgt. Vul het stuk zelf in.');

  const { hasAddress: _supplierAddress, ...supplier } = party(child(root, 'AccountingSupplierParty'));
  const { countryCode: _buyerCountry, ...buyer } = party(child(root, 'AccountingCustomerParty'));
  const iban = children(root, 'PaymentMeans').map((p) => compact(textAt(p, 'PayeeFinancialAccount', 'ID'))).find((i) => i && /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(i)) ?? null;
  const items = children(root, creditNote ? 'CreditNoteLine' : 'InvoiceLine').map((l) => textAt(l, 'Item', 'Name')).filter((n) => n !== null);
  const description = (items.length > 0 ? items.slice(0, 3).join(', ') : (textAt(root, 'Note') ?? '')).replace(/\s+/g, ' ').slice(0, 200);

  return {
    invoice: {
      source: 'ubl',
      creditNote,
      supplier: { ...supplier, iban },
      buyer,
      invoiceNumber: textAt(root, 'ID')?.slice(0, 100) ?? null,
      invoiceDate,
      deliveryDate: date(textAt(root, 'Delivery', 'ActualDeliveryDate') ?? textAt(root, 'InvoicePeriod', 'EndDate'), 'De leverdatum'),
      dueDate: date(textAt(root, 'DueDate') ?? textAt(root, 'PaymentMeans', 'PaymentDueDate'), 'De vervaldatum'),
      currency,
      totalCents,
      amountDueCents,
      roundingCents,
      vatLines,
      description,
      paymentReference: children(root, 'PaymentMeans').map((p) => textAt(p, 'PaymentID')?.trim().slice(0, 140)).find((r) => r) ?? null,
    },
    pdf: embeddedPdf(root),
    sale: saleDetails(root),
  };
}

/** Whether a party of the file is this administration, by its enterprise or VAT number. Null when the file or the administration has none. */
export function isSameParty(party: { vatId: string | null; enterpriseNumber: string | null }, own: { vatId: string | null; enterpriseNumber: string | null }): boolean | null {
  const numbers = (p: typeof own) => [compact(p.vatId), p.enterpriseNumber, p.vatId?.startsWith('BE') ? normalizeEnterpriseNumber(p.vatId) : null].filter((n): n is string => !!n);
  const [theirs, ours] = [numbers(party), numbers(own)];
  if (theirs.length === 0 || ours.length === 0) return null;
  return theirs.some((n) => ours.includes(n));
}

/** What the proposal does with one VAT category of the file (BE29). */
export type UblLine =
  /** `code` names the standard code; without one the amount is proposed including VAT, without deduction. */
  { baseCents: Cents; vatCents: Cents; kind: 'charged' | 'zero' | 'reverse_charge' | 'gross'; rateBps: number; code: string | null; note: string | null };

const CHECK = ' Controleer de btw-code op de regel.';

export function ublLines(u: Pick<StoredUbl, 'supplier' | 'vatLines'>): UblLine[] {
  // The VAT number says under which country's rules the supplier invoices; the address only stands in for it.
  const country = u.supplier.vatId ? vatIdCountry(u.supplier.vatId) : u.supplier.countryCode;
  const belgian = country === 'BE';
  const eu = !!country && (EU_COUNTRIES as readonly string[]).includes(country);
  return u.vatLines.map((l): UblLine => {
    const line = { baseCents: l.baseCents, vatCents: l.vatCents, rateBps: l.rateBps };
    const gross = (note: string | null): UblLine => ({ ...line, kind: 'gross', code: null, note });
    if (l.vatCents !== 0 && l.category !== 'S') return gross(`De e-factuur rekent btw onder categorie ${l.category ?? '(geen)'}, en die hoort geen btw te hebben. Het bedrag is zonder aftrek voorgesteld.${CHECK}`);
    switch (l.category) {
      case 'S':
        if (!country) return gross(`De e-factuur zegt niet in welk land de leverancier btw betaalt. Het bedrag is zonder aftrek voorgesteld.${CHECK}`);
        if (!belgian) return gross('Buitenlandse btw is niet aftrekbaar in de Belgische aangifte; het bedrag inclusief btw gaat naar de kosten.');
        return l.rateBps === 0 ? gross(`De e-factuur noemt een normaal tarief van 0%. Het bedrag is zonder btw voorgesteld.${CHECK}`) : { ...line, kind: 'charged', code: null, note: null };
      case 'Z':
        return belgian ? { ...line, kind: 'zero', code: 'I0', note: null } : gross(`De buitenlandse leverancier rekent 0% btw. Moet je de btw zelf aangeven, kies dan een code met verlegde btw.${CHECK}`);
      case 'AE':
        if (belgian) return { ...line, kind: 'reverse_charge', code: 'IVERL', note: 'De btw is naar jou verlegd (medecontractant) en voorgesteld aan 21%. Geldt 6%, kies dan IVERL6.' };
        if (!country) return gross(`De btw is verlegd, maar het land van de leverancier ontbreekt.${CHECK}`);
        return eu
          ? { ...line, kind: 'reverse_charge', code: 'IEUD', note: `De btw is verlegd door een leverancier uit een ander EU-land. Voorgesteld als dienst (rooster 88); kies IEUG als je goederen kocht (rooster 86).` }
          : { ...line, kind: 'reverse_charge', code: 'IBEUD', note: 'De btw is verlegd door een leverancier van buiten de EU. Voorgesteld als dienst (rooster 87); bij goederen is het invoer.' };
      case 'K':
        if (belgian || !eu) return gross(`Een intracommunautaire levering van deze leverancier kan niet kloppen: zijn btw-nummer is niet van een ander EU-land.${CHECK}`);
        return { ...line, kind: 'reverse_charge', code: 'IEUG', note: 'Een intracommunautaire handeling. Voorgesteld als goederen (rooster 86); kies IEUD als je een dienst afnam (rooster 88). De e-factuur zegt dat niet.' };
      case 'E':
      case 'O':
        return belgian ? { ...line, kind: 'gross', code: null, note: null } : gross(`De buitenlandse leverancier rekent geen btw (categorie ${l.category}). Moet je de btw zelf aangeven, kies dan een code met verlegde btw.${CHECK}`);
      case 'G':
        return gross('De leverancier noemt dit uitvoer. Bij goederen van buiten de EU staat de btw op het invoerdocument van de vervoerder.');
      default:
        return gross(`De e-factuur heeft een btw-categorie die in België niet bestaat (${l.category ?? 'geen'}). Het bedrag is zonder aftrek voorgesteld.${CHECK}`);
    }
  });
}

/** The same shape as an answer of the extraction; `ubl` holds what only a file can say. */
export function ublExtraction(u: StoredUbl): ParsedExtraction {
  const { iban, ...supplier } = u.supplier;
  const country = supplier.vatId ? vatIdCountry(supplier.vatId) : supplier.countryCode;
  const lines = ublLines(u);
  const rounded = u.totalCents + u.roundingCents;
  return {
    documentType: u.creditNote ? 'credit_note' : 'invoice',
    supplier: { ...supplier, kvkNumber: null, countryCode: supplier.countryCode ?? country, iban },
    invoiceNumber: u.invoiceNumber,
    invoiceDate: u.invoiceDate,
    deliveryDate: u.deliveryDate,
    dueDate: u.dueDate,
    currency: u.currency,
    totalCents: rounded,
    amountDueCents: u.amountDueCents === rounded ? null : u.amountDueCents,
    vatLines: u.vatLines.map(({ category: _c, ...l }) => l),
    vatTreatment: lines.some((l) => l.kind === 'reverse_charge') ? 'reverse_charge' : 'charged',
    supplyType: 'unknown',
    customerDetailsOnDocument: !!u.buyer.name && u.buyer.hasAddress,
    description: u.description,
    ubl: { lines, roundingCents: u.roundingCents, otherBuyer: u.otherBuyer ? (u.buyer.name ?? 'een ander') : null },
  };
}
