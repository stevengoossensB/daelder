import { describe, expect, it } from 'vitest';
import { parseReading, proposePurchase } from './purchase';
import { STANDARD_VAT_CODES } from './seed-data';
import { UblError, isUblInvoice, readUbl } from './ubl';
import { vatCodeMap } from './vat';

/** Invented e-invoices, never from fixtures/. */
interface Sub { base: string; vat: string; category: string; percent?: string }
interface Options {
  root?: 'Invoice' | 'CreditNote';
  type?: string;
  subtotals?: Sub[];
  inclusive?: string;
  prepaid?: string;
  payable?: string;
  currency?: string;
  supplierVat?: string | null;
  supplierCountry?: string;
  extra?: string;
  lines?: string[];
  dates?: string;
}

function ubl(o: Options = {}): string {
  const root = o.root ?? 'Invoice';
  const currency = o.currency ?? 'EUR';
  const subtotals = o.subtotals ?? [{ base: '100.00', vat: '21.00', category: 'S', percent: '21' }];
  const vat = o.supplierVat === undefined ? 'NL000099998B57' : o.supplierVat;
  return `<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>F-2026-001</cbc:ID>
  ${o.dates ?? '<cbc:IssueDate>2026-03-02</cbc:IssueDate><cbc:DueDate>2026-03-16</cbc:DueDate>'}
  ${o.type ? `<cbc:InvoiceTypeCode>${o.type}</cbc:InvoiceTypeCode>` : ''}
  <cbc:DocumentCurrencyCode>${currency}</cbc:DocumentCurrencyCode>
  ${o.extra ?? ''}
  <cac:AccountingSupplierParty><cac:Party>
    <cac:PartyName><cbc:Name>Voorbeeld &amp; Zoon B.V.</cbc:Name></cac:PartyName>
    <cac:PostalAddress><cac:Country><cbc:IdentificationCode>${o.supplierCountry ?? 'NL'}</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    ${vat ? `<cac:PartyTaxScheme><cbc:CompanyID>${vat}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : ''}
    <cac:PartyLegalEntity><cbc:RegistrationName>Voorbeeld en Zoon B.V.</cbc:RegistrationName><cbc:CompanyID schemeID="0106">12345678</cbc:CompanyID></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party>
    <cac:PartyName><cbc:Name>Testbedrijf</cbc:Name></cac:PartyName>
    <cac:PostalAddress><cbc:StreetName>Teststraat 1</cbc:StreetName><cbc:CityName>Utrecht</cbc:CityName></cac:PostalAddress>
  </cac:Party></cac:AccountingCustomerParty>
  <cac:PaymentMeans><cac:PayeeFinancialAccount><cbc:ID>NL91 ABNA 0417 1643 00</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>
  <cac:TaxTotal><cbc:TaxAmount currencyID="${currency}">0</cbc:TaxAmount>${subtotals
    .map((s) => `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="${currency}">${s.base}</cbc:TaxableAmount><cbc:TaxAmount currencyID="${currency}">${s.vat}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>${s.category}</cbc:ID>${s.percent === undefined ? '' : `<cbc:Percent>${s.percent}</cbc:Percent>`}</cac:TaxCategory></cac:TaxSubtotal>`)
    .join('')}</cac:TaxTotal>
  <cac:LegalMonetaryTotal><cbc:TaxInclusiveAmount>${o.inclusive ?? '121.00'}</cbc:TaxInclusiveAmount>${o.prepaid ? `<cbc:PrepaidAmount>${o.prepaid}</cbc:PrepaidAmount>` : ''}<cbc:PayableAmount>${o.payable ?? o.inclusive ?? '121.00'}</cbc:PayableAmount></cac:LegalMonetaryTotal>
  ${(o.lines ?? ['Hosting maart']).map((n) => `<cac:${root}Line><cac:Item><cbc:Name>${n}</cbc:Name></cac:Item></cac:${root}Line>`).join('')}
</${root}>`;
}

const bytes = (s: string) => new TextEncoder().encode(s);
const readXml = (xml: string) => readUbl(bytes(xml), NOBODY).answer;
const NOBODY = { names: [], vatId: null, kvkNumber: null, iban: null, postalCode: null };
const read = (o: Options = {}) => readUbl(bytes(ubl(o)), NOBODY).answer;
const codes = vatCodeMap(STANDARD_VAT_CODES);
function lines(o: Options) {
  const r = parseReading(read(o));
  if (!r.ok) throw new Error(r.error);
  const p = proposePurchase({ extraction: r.value, remembered: null, codes, accounts: { fallbackExpense: 'KOSTEN', prepayment: 'VOORUIT' } });
  return { rows: p.lines.map((l) => [l.vatCode, l.amountCents, l.vatCents ?? null]), warnings: p.warnings.map((w) => w.code) };
}

describe('reading a UBL invoice', () => {
  it('takes every field from the file', () => {
    expect(read()).toEqual({
      document_type: 'invoice',
      supplier: { name: 'Voorbeeld & Zoon B.V.', vat_id: 'NL000099998B57', kvk_number: '12345678', country_code: 'NL', iban: 'NL91ABNA0417164300' },
      invoice_number: 'F-2026-001',
      invoice_date: '2026-03-02',
      delivery_date: null,
      due_date: '2026-03-16',
      currency: 'EUR',
      total_amount: '121.00',
      amount_due: null,
      vat_lines: [{ rate_percent: '21', base_amount: '100.00', vat_amount: '21.00' }],
      vat_treatment: 'charged',
      supply_type: 'unknown',
      customer_details_on_document: true,
      description: 'Hosting maart',
    });
    expect(lines({})).toEqual({ rows: [['I21', 10000, 2100]], warnings: [] });
  });

  it('two rates and an exempt part', () => {
    const o = { inclusive: '240.00', subtotals: [{ base: '100.00', vat: '21.00', category: 'S', percent: '21.00' }, { base: '100', vat: '9', category: 'S', percent: '9' }, { base: '10.000', vat: '0.0', category: 'E' }] };
    expect(lines(o)).toEqual({ rows: [['I21', 10000, 2100], ['I9', 10000, 900], ['IGEEN', 1000, null]], warnings: [] });
  });

  it('a credit note gets negative lines, as its own document and as an invoice below zero', () => {
    expect(lines({ root: 'CreditNote' })).toEqual({ rows: [['I21', -10000, -2100]], warnings: [] });
    expect(lines({ type: '381' }).rows).toEqual([['I21', -10000, -2100]]);
    const below = { inclusive: '-121.00', subtotals: [{ base: '-100.00', vat: '-21.00', category: 'S', percent: '21' }] };
    expect(read(below)).toMatchObject({ document_type: 'credit_note', total_amount: '121.00', vat_lines: [{ base_amount: '100.00', vat_amount: '21.00' }] });
    expect(lines(below)).toEqual({ rows: [['I21', -10000, -2100]], warnings: [] });
  });

  it('reverse-charged VAT follows the category in the file and the country of the supplier', () => {
    const zero = (category: string) => ({ inclusive: '100.00', subtotals: [{ base: '100.00', vat: '0.00', category, percent: '0' }] });
    expect(lines(zero('AE')).rows).toEqual([['IVERL', 10000, null]]);
    expect(lines({ ...zero('AE'), supplierVat: 'DE123456789', supplierCountry: 'DE' }).rows).toEqual([['IEUD', 10000, null]]);
    expect(read({ ...zero('K'), supplierVat: 'DE123456789', supplierCountry: 'DE' })).toMatchObject({ vat_treatment: 'intra_community' });
    expect(lines(zero('E')).rows).toEqual([['IGEEN', 10000, null]]);
    expect(lines(zero('O')).rows).toEqual([['IGEEN', 10000, null]]);
  });

  it('VAT of another country is never deducted, also at 21%', () => {
    expect(lines({ supplierVat: 'BE0123456789', supplierCountry: 'BE' })).toEqual({ rows: [['IGEEN', 12100, null]], warnings: ['foreign_vat'] });
    expect(lines({ supplierVat: null, supplierCountry: 'BE' }).rows).toEqual([['IGEEN', 12100, null]]);
    // A foreign company with a Dutch VAT id charges Dutch VAT.
    expect(lines({ supplierCountry: 'BE' }).rows).toEqual([['I21', 10000, 2100]]);
  });

  it('charged and reverse-charged VAT on one invoice is left to the user', () => {
    const o = { inclusive: '221.00', subtotals: [{ base: '100.00', vat: '21.00', category: 'S', percent: '21' }, { base: '100.00', vat: '0.00', category: 'AE', percent: '0' }] };
    expect(read(o)).toMatchObject({ total_amount: null, vat_lines: [] });
  });

  it('a settled prepayment is the difference; an invoice that is already paid stays open in full', () => {
    expect(read({ prepaid: '50.00', payable: '71.00' })).toMatchObject({ total_amount: '121.00', amount_due: '71.00' });
    expect(read({ prepaid: '121.00', payable: '0.00' })).toMatchObject({ total_amount: '121.00', amount_due: null });
    // Rounding is not a prepayment.
    expect(read({ payable: '121.02' })).toMatchObject({ total_amount: '121.00', amount_due: null });
  });

  it('dates: the due date of a credit note, the delivery date, and nonsense left out', () => {
    expect(read({ extra: '<cac:Delivery><cbc:ActualDeliveryDate>2026-02-27</cbc:ActualDeliveryDate></cac:Delivery>' })).toMatchObject({ delivery_date: '2026-02-27' });
    expect(read({ dates: '<cbc:IssueDate>2026-02-31</cbc:IssueDate>' })).toMatchObject({ invoice_date: null, due_date: null });
  });

  it('describes more than one line, within 80 characters', () => {
    expect(read({ lines: ['Papier', 'Inkt', 'Pennen'] }).description).toBe('Papier en 2 andere regels');
    expect(read({ lines: ['Papier', 'Inkt'] }).description).toBe('Papier en 1 andere regel');
    expect(read({ lines: ['x'.repeat(300), 'Inkt'] }).description).toHaveLength(80);
    expect(read({ lines: [] }).description).toBe('');
  });

  it('never takes the own company as the supplier', () => {
    const me = { names: ['Voorbeeld & Zoon'], vatId: 'NL000099998B57', kvkNumber: '12345678', iban: 'NL91ABNA0417164300', postalCode: null };
    expect(readUbl(bytes(ubl()), me).answer.supplier).toEqual({ name: null, vat_id: null, kvk_number: null, country_code: 'NL', iban: null });
  });

  it('leaves an amount out that it cannot read exactly', () => {
    expect(read({ inclusive: '121.005', payable: '121.00' })).toMatchObject({ total_amount: null, vat_lines: [] });
    expect(read({ subtotals: [{ base: '1e2', vat: '21.00', category: 'S', percent: '21' }] })).toMatchObject({ total_amount: null, vat_lines: [] });
    // Without a percentage the rate is not known.
    expect(read({ subtotals: [{ base: '100.00', vat: '21.00', category: 'S' }] })).toMatchObject({ total_amount: null });
  });

  it('reads an invoice in a Peppol envelope, and the encoding of the file', () => {
    const inner = ubl().replace(/^<\?xml[^>]*>\s*/, '');
    expect(readUbl(bytes(`<StandardBusinessDocument><StandardBusinessDocumentHeader/>${inner}</StandardBusinessDocument>`), NOBODY).answer.invoice_number).toBe('F-2026-001');
    const latin = ubl({ lines: ['Café'] }).replace('UTF-8', 'ISO-8859-1');
    expect(readUbl(Uint8Array.from(latin, (c) => c.charCodeAt(0)), NOBODY).answer.description).toBe('Café');
  });

  it('gives the pdf that is inside the file, and only a pdf', () => {
    const attachment = (mime: string, data: string) => `<cac:AdditionalDocumentReference><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="${mime}" filename="f.pdf">${data}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`;
    const pdf = btoa('%PDF-1.4 invented');
    expect(new TextDecoder().decode(readUbl(bytes(ubl({ extra: attachment('application/pdf', `\n${pdf}\n`) })), NOBODY).pdf!)).toBe('%PDF-1.4 invented');
    expect(readUbl(bytes(ubl({ extra: attachment('application/pdf', btoa('<html>no pdf</html>')) })), NOBODY).pdf).toBeNull();
    expect(readUbl(bytes(ubl({ extra: attachment('application/pdf', '%%%') })), NOBODY).pdf).toBeNull();
    expect(readUbl(bytes(ubl()), NOBODY).pdf).toBeNull();
  });
});

describe('what is not a UBL invoice', () => {
  it.each([
    ['another xml file', '<?xml version="1.0"?><Document><BkToCstmrStmt/></Document>'],
    ['an xml file with that name but nothing in it', '<Invoice/>'],
    ['a broken file', '<?xml version="1.0"?><Invoice><ID>1</ID>'],
    ['a file with a DOCTYPE', '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><Invoice><ID>&a;</ID></Invoice>'],
  ])('%s is refused', (_, text) => {
    expect(isUblInvoice(bytes(text))).toBe(false);
    expect(() => readUbl(bytes(text), NOBODY)).toThrow(UblError);
  });

  it('an invoice is recognised', () => {
    expect(isUblInvoice(bytes(ubl()))).toBe(true);
    expect(isUblInvoice(bytes(ubl({ root: 'CreditNote' })))).toBe(true);
  });
});

describe('what looks right but is not certain', () => {
  const open = { total_amount: null, amount_due: null, vat_lines: [], vat_treatment: 'charged' };

  it('an invoice from the own company is a sales invoice, so nothing to deduct', () => {
    const me = { ...NOBODY, vatId: 'NL000099998B57' };
    expect(readUbl(bytes(ubl()), me).answer).toMatchObject(open);
  });

  it('the VAT in the currency of the invoice, also when the parts do not name theirs', () => {
    const inEuro = '<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount>90.00</cbc:TaxableAmount><cbc:TaxAmount>19.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>';
    const xml = ubl({ currency: 'USD' });
    expect(readXml(xml.replace('<cac:TaxTotal>', `${inEuro}<cac:TaxTotal>`))).toMatchObject({ currency: 'USD', total_amount: '121.00', vat_lines: [{ base_amount: '100.00', vat_amount: '21.00' }] });
  });

  it('a total in another currency than the invoice', () => {
    expect(readXml(ubl().replace(/(<cbc:TaxInclusiveAmount)[^>]*/, '$1 currencyID="USD"'))).toMatchObject(open);
  });

  it('a prepayment that does not explain what must be paid, such as with withholding tax', () => {
    const xml = ubl({ inclusive: '122.00', subtotals: [{ base: '100.00', vat: '22.00', category: 'S', percent: '22' }] }).replace(/<cbc:PayableAmount[^<]*<\/cbc:PayableAmount>/, '<cbc:PrepaidAmount currencyID="EUR">2.00</cbc:PrepaidAmount><cbc:PayableAmount currencyID="EUR">100.00</cbc:PayableAmount>');
    expect(xml).toContain('PrepaidAmount');
    expect(readXml(xml)).toMatchObject(open);
    const rounded = ubl().replace(/<cbc:PayableAmount[^<]*<\/cbc:PayableAmount>/, '<cbc:PrepaidAmount currencyID="EUR">20.98</cbc:PrepaidAmount><cbc:PayableRoundingAmount currencyID="EUR">-0.02</cbc:PayableRoundingAmount><cbc:PayableAmount currencyID="EUR">100.00</cbc:PayableAmount>');
    expect(readXml(rounded)).toMatchObject({ total_amount: '121.00', amount_due: '100.00' });
  });
});
