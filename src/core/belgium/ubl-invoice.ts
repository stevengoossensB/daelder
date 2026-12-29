import { type Cents, assertCents } from '../money';
import { type Grid } from './grids';
import { isValidEnterpriseNumber, normalizeEnterpriseNumber, structuredCommunication } from './identifiers';

/**
 * A final sales invoice or credit note as an e-invoice: UBL 2.1 following Peppol BIS Billing 3.0 (BE65 in
 * docs/beslissingen-belgie.md). It says what the PDF says, from the same snapshot. Reading one is ./ubl.ts.
 */

export class EInvoiceError extends Error {}

interface Party {
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string;
  vatId: string | null;
  kvkNumber: string | null;
  enterpriseNumber?: string | null;
}

export interface EInvoice {
  kind: 'invoice' | 'credit_note';
  number: string;
  invoiceDate: string;
  deliveryDate: string | null;
  dueDate: string | null;
  reference: string | null;
  notes: string | null;
  seller: Party & { name: string; iban: string | null; bic?: string; email: string | null; phone: string | null };
  buyer: Party & { companyName: string; attention: string | null };
  lines: { description: string; quantityMilli: number; unit: string | null; unitPriceCents: Cents; lineTotalCents: Cents; vatRateBps: number; vatCode: string }[];
  vat: {
    perCode: { code: string; rateBps: number; mechanism: string; baseCents: Cents; vatCents: Cents; note: string | null }[];
    credited: { number: string; invoiceDate: string } | null;
  };
  /** The grid of the base per VAT code; null for turnover that is in no grid. */
  grids: ReadonlyMap<string, Grid | null>;
  subtotalCents: Cents;
  vatCents: Cents;
  totalCents: Cents;
  pdf: { filename: string; base64: string } | null;
}

// Control characters are not allowed in XML 1.0 at all; half a surrogate pair is not a character.
const esc = (s: string) =>
  s
    .replace(/\p{Surrogate}/gu, '\ufffd')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

const filled = (s: string | null | undefined) => s?.trim() || null;
const compact = (s: string | null | undefined) => s?.replace(/[^A-Za-z0-9+*]/g, '').toUpperCase() || null;

/** An element with text, or nothing when there is no text: Peppol refuses empty elements. */
function el(name: string, value: string | null | undefined, attributes = ''): string {
  const text = filled(value);
  return text ? `<cbc:${name}${attributes}>${esc(text)}</cbc:${name}>` : '';
}

/** An integer with a fixed number of decimals behind it as a decimal number: (123456, 2) -> "1234.56". */
function decimal(value: number, decimals: number): string {
  if (!Number.isSafeInteger(value)) throw new Error(`Not an integer: ${value}`);
  const digits = Math.abs(value).toString().padStart(decimals + 1, '0');
  return `${value < 0 ? '-' : ''}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`;
}

function amount(name: string, cents: Cents): string {
  assertCents(cents);
  return `<cbc:${name} currencyID="EUR">${decimal(cents, 2)}</cbc:${name}>`;
}

/**
 * The Peppol scheme of a VAT number, by its prefix. Belgium and the countries that dropped the VAT number as
 * address are not here: Peppol has no address for those customers that Daelder knows.
 */
const VAT_SCHEMES: Record<string, string> = {
  AT: '9914', BG: '9926', CY: '9928', CZ: '9929', DE: '9930', EE: '9931', EL: '9933', ES: '9920', FR: '9957', GB: '9932', HR: '9934', HU: '9910',
  IE: '9935', IT: '0211', LT: '9937', LU: '9938', LV: '9939', MT: '9943', NL: '9944', PL: '9945', PT: '9946', RO: '9947', SI: '9949', SK: '9950',
};

const enterpriseNumberOf = (p: Party): string | null => {
  const vatId = compact(p.vatId);
  return [p.enterpriseNumber, vatId?.startsWith('BE') ? vatId : null].map((n) => (n ? normalizeEnterpriseNumber(n) : null)).find((n) => n && isValidEnterpriseNumber(n)) ?? null;
};

/** The electronic address: for a Belgian company its enterprise number, for a Dutch one its KVK number, for others the VAT number. */
function endpoint(p: Party): { scheme: string; id: string } | null {
  const enterpriseNumber = enterpriseNumberOf(p);
  if (enterpriseNumber) return { scheme: '0208', id: enterpriseNumber };
  const kvk = p.kvkNumber?.trim() ?? '';
  if (p.countryCode === 'NL' && /^\d{8}$/.test(kvk)) return { scheme: '0106', id: kvk };
  const vatId = compact(p.vatId);
  const scheme = vatId ? VAT_SCHEMES[vatId.slice(0, 2)] : undefined;
  return vatId && scheme ? { scheme, id: vatId } : null;
}

type Category = 'S' | 'Z' | 'AE' | 'K' | 'G' | 'E';
const EXEMPTION_CODES: Partial<Record<Category, string>> = { AE: 'VATEX-EU-AE', K: 'VATEX-EU-IC', G: 'VATEX-EU-G' };
/** For a code without a text of its own, such as turnover outside the VAT. */
const DEFAULT_REASONS: Partial<Record<Category, string>> = { AE: 'Btw verlegd', K: 'Intracommunautaire handeling', G: 'Uitvoer', E: 'Niet onderworpen aan btw' };

/** The category as FPS Finance reads the codes of UNCL5305 (BE65). */
function categoryOf(code: string, mechanism: string, grids: EInvoice['grids']): Category {
  if (mechanism === 'charged') return 'S';
  const grid = grids.get(code);
  switch (grid) {
    case '00':
      return 'Z';
    case '45':
      return 'AE';
    case '44':
    case '46':
      return 'K';
    case '47':
      return 'G';
    case null:
      return 'E';
    default:
      throw new EInvoiceError(`Voor btw-code ${code} bestaat geen categorie in een e-factuur.`);
  }
}

/** Common unit names in the languages of an invoice as codes of UN/ECE Recommendation 20; anything else is counted as pieces. */
const UNITS: Record<string, string> = {
  uur: 'HUR', uren: 'HUR', u: 'HUR', minuut: 'MIN', minuten: 'MIN', min: 'MIN', dag: 'DAY', dagen: 'DAY', week: 'WEE', weken: 'WEE', maand: 'MON', maanden: 'MON', kwartaal: 'QAN', jaar: 'ANN',
  km: 'KMT', kilometer: 'KMT', m: 'MTR', meter: 'MTR', cm: 'CMT', m2: 'MTK', 'm²': 'MTK', m3: 'MTQ', 'm³': 'MTQ', kg: 'KGM', kilo: 'KGM', kilogram: 'KGM', g: 'GRM', gram: 'GRM', ton: 'TNE', l: 'LTR', liter: 'LTR', kwh: 'KWH',
  hour: 'HUR', hours: 'HUR', day: 'DAY', days: 'DAY', weeks: 'WEE', month: 'MON', months: 'MON', year: 'ANN', years: 'ANN',
  heure: 'HUR', heures: 'HUR', h: 'HUR', jour: 'DAY', jours: 'DAY', semaine: 'WEE', semaines: 'WEE', mois: 'MON', an: 'ANN', ans: 'ANN',
  stunde: 'HUR', stunden: 'HUR', tag: 'DAY', tage: 'DAY', woche: 'WEE', wochen: 'WEE', monat: 'MON', monate: 'MON', jahr: 'ANN', jahre: 'ANN',
};
const unitCode = (unit: string | null) => UNITS[unit?.trim().toLowerCase().replace(/\.$/, '') ?? ''] ?? 'C62';

function partyXml(p: Party, name: string, contact: string): string {
  const address = endpoint(p)!;
  const legalId = enterpriseNumberOf(p);
  const kvk = p.countryCode === 'NL' ? filled(p.kvkNumber) : null;
  const vatId = compact(p.vatId);
  return (
    `<cac:Party><cbc:EndpointID schemeID="${address.scheme}">${esc(address.id)}</cbc:EndpointID>` +
    `<cac:PartyName>${el('Name', name)}</cac:PartyName>` +
    `<cac:PostalAddress>${el('StreetName', p.addressLine1)}${el('AdditionalStreetName', p.addressLine2)}${el('CityName', p.city)}${el('PostalZone', p.postalCode)}<cac:Country>${el('IdentificationCode', p.countryCode)}</cac:Country></cac:PostalAddress>` +
    (vatId ? `<cac:PartyTaxScheme>${el('CompanyID', vatId)}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : '') +
    `<cac:PartyLegalEntity>${el('RegistrationName', name)}${legalId ? el('CompanyID', legalId, ' schemeID="0208"') : el('CompanyID', kvk, ' schemeID="0106"')}</cac:PartyLegalEntity>` +
    (contact ? `<cac:Contact>${contact}</cac:Contact>` : '') +
    '</cac:Party>'
  );
}

/** Why no e-invoice can be made for this customer; null when it can. For a draft too, while it can still be solved. */
export function eInvoiceProblem(buyer: Party): string | null {
  if (endpoint(buyer)) return null;
  return buyer.countryCode === 'BE'
    ? 'Deze klant heeft geen ondernemingsnummer of btw-nummer. Een particulier heeft geen e-factuur nodig; is het een onderneming, vul het nummer dan in bij het contact.'
    : 'Voor deze klant is er geen adres voor een e-factuur: er is geen btw-nummer van een land dat Daelder daarvoor kent.';
}

export function buildUblInvoice(v: EInvoice): string {
  const problem = eInvoiceProblem(v.buyer);
  if (problem) throw new EInvoiceError(problem);
  if (!endpoint(v.seller)) throw new EInvoiceError('Het ondernemingsnummer van je eigen onderneming ontbreekt op deze factuur.');
  if (v.lines.length === 0) throw new EInvoiceError('Deze factuur heeft geen regels.');

  const credit = v.kind === 'credit_note';
  const root = credit ? 'CreditNote' : 'Invoice';
  const codes = new Map(v.vat.perCode.map((c) => [c.code, { ...c, category: categoryOf(c.code, c.mechanism, v.grids) }]));

  // One subtotal per category and rate: two codes can share them, such as goods and services in the EU.
  const subtotals = new Map<string, { category: Category; rateBps: number; baseCents: Cents; vatCents: Cents; reasons: Set<string> }>();
  for (const c of codes.values()) {
    const key = `${c.category} ${c.rateBps}`;
    const t = subtotals.get(key) ?? { category: c.category, rateBps: c.rateBps, baseCents: 0, vatCents: 0, reasons: new Set<string>() };
    t.baseCents += c.baseCents;
    t.vatCents += c.vatCents;
    const reason = filled(c.note) ?? DEFAULT_REASONS[c.category];
    if (reason) t.reasons.add(reason);
    subtotals.set(key, t);
  }
  const taxCategory = (tag: string, category: Category, rateBps: number, reasons?: Set<string>) => {
    const exempt = reasons && category !== 'S' && category !== 'Z';
    return `<cac:${tag}><cbc:ID>${category}</cbc:ID><cbc:Percent>${decimal(rateBps, 2)}</cbc:Percent>${exempt ? `${el('TaxExemptionReasonCode', EXEMPTION_CODES[category])}${el('TaxExemptionReason', [...reasons].join('. '))}` : ''}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:${tag}>`;
  };

  // Peppol allows one note. The legal texts are in it too, for a reader that does not show the reason.
  const note = [...new Set(v.vat.perCode.map((c) => filled(c.note))), filled(v.notes)].filter(Boolean).join('\n');
  const seller = v.seller;
  const iban = compact(seller.iban);
  const lines = v.lines.map((l, i) => {
    const code = codes.get(l.vatCode);
    if (!code) throw new EInvoiceError(`Btw-code ${l.vatCode} van regel ${i + 1} staat niet in de btw van de factuur.`);
    // A price is never negative in Peppol: a discount is a negative quantity.
    const quantityMilli = l.unitPriceCents < 0 ? -l.quantityMilli : l.quantityMilli;
    const text = l.description.trim();
    const name = text.split('\n')[0]!.trim().slice(0, 200);
    return (
      `<cac:${root}Line><cbc:ID>${i + 1}</cbc:ID><cbc:${credit ? 'Credited' : 'Invoiced'}Quantity unitCode="${unitCode(l.unit)}">${decimal(quantityMilli, 3)}</cbc:${credit ? 'Credited' : 'Invoiced'}Quantity>` +
      `${amount('LineExtensionAmount', l.lineTotalCents)}<cac:Item>${name === text ? '' : el('Description', text)}${el('Name', name)}${taxCategory('ClassifiedTaxCategory', code.category, code.rateBps)}</cac:Item>` +
      `<cac:Price>${amount('PriceAmount', Math.abs(l.unitPriceCents))}</cac:Price></cac:${root}Line>`
    );
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">`,
    '<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>',
    '<cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>',
    el('ID', v.number),
    el('IssueDate', v.invoiceDate),
    credit ? '' : el('DueDate', v.dueDate),
    credit ? '<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>' : '<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>',
    el('Note', note),
    '<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>',
    // Mandatory. Without a reference of the customer the own number stands in for it.
    el('BuyerReference', filled(v.reference) ?? v.number),
    v.vat.credited ? `<cac:BillingReference><cac:InvoiceDocumentReference>${el('ID', v.vat.credited.number)}${el('IssueDate', v.vat.credited.invoiceDate)}</cac:InvoiceDocumentReference></cac:BillingReference>` : '',
    v.pdf
      ? `<cac:AdditionalDocumentReference>${el('ID', v.number)}<cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="${esc(v.pdf.filename)}">${v.pdf.base64}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`
      : '',
    `<cac:AccountingSupplierParty>${partyXml(seller, seller.name, el('Telephone', seller.phone) + el('ElectronicMail', seller.email))}</cac:AccountingSupplierParty>`,
    `<cac:AccountingCustomerParty>${partyXml(v.buyer, v.buyer.companyName, el('Name', v.buyer.attention))}</cac:AccountingCustomerParty>`,
    // An intra-Community supply needs the date and the country.
    `<cac:Delivery>${el('ActualDeliveryDate', v.deliveryDate ?? v.invoiceDate)}<cac:DeliveryLocation><cac:Address><cac:Country>${el('IdentificationCode', v.buyer.countryCode)}</cac:Country></cac:Address></cac:DeliveryLocation></cac:Delivery>`,
    iban && !credit
      ? `<cac:PaymentMeans><cbc:PaymentMeansCode name="Overschrijving">30</cbc:PaymentMeansCode>${el('PaymentID', structuredCommunication(v.number) ?? v.number)}<cac:PayeeFinancialAccount>${el('ID', iban)}${el('Name', seller.name)}${filled(seller.bic) ? `<cac:FinancialInstitutionBranch>${el('ID', compact(seller.bic))}</cac:FinancialInstitutionBranch>` : ''}</cac:PayeeFinancialAccount></cac:PaymentMeans>`
      : '',
    credit ? `<cac:PaymentTerms>${el('Note', `Creditnota${v.vat.credited ? ` bij factuur ${v.vat.credited.number}` : ''}`)}</cac:PaymentTerms>` : '',
    `<cac:TaxTotal>${amount('TaxAmount', v.vatCents)}${[...subtotals.values()].map((t) => `<cac:TaxSubtotal>${amount('TaxableAmount', t.baseCents)}${amount('TaxAmount', t.vatCents)}${taxCategory('TaxCategory', t.category, t.rateBps, t.reasons)}</cac:TaxSubtotal>`).join('')}</cac:TaxTotal>`,
    `<cac:LegalMonetaryTotal>${amount('LineExtensionAmount', v.subtotalCents)}${amount('TaxExclusiveAmount', v.subtotalCents)}${amount('TaxInclusiveAmount', v.totalCents)}${amount('PayableAmount', v.totalCents)}</cac:LegalMonetaryTotal>`,
    ...lines,
    `</${root}>`,
  ]
    .filter(Boolean)
    .join('\n') + '\n';
}
