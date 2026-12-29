import { describe, expect, it } from 'vitest';
import { child, children, parseXml, textAt } from '../xml';
import { type Grid } from './grids';
import { parseUbl } from './ubl';
import { type EInvoice, EInvoiceError, buildUblInvoice, eInvoiceProblem } from './ubl-invoice';
import { BELGIAN_VAT_CODES } from './seed-data';

const grids = new Map<string, Grid | null>(BELGIAN_VAT_CODES.map((c) => [c.code, c.baseRubric as Grid | null]));

type Line = { code: string; quantityMilli?: number; unitPriceCents: number; description?: string; unit?: string };

/** An invoice with its totals, as finalizing makes them. */
export function sample(over: Partial<EInvoice> = {}, input: Line[] = [{ code: 'V21', unitPriceCents: 10_000 }]): EInvoice {
  const lines = input.map((l) => {
    const code = BELGIAN_VAT_CODES.find((c) => c.code === l.code)!;
    const quantityMilli = l.quantityMilli ?? 1000;
    return { description: l.description ?? 'Advies', quantityMilli, unit: l.unit ?? null, unitPriceCents: l.unitPriceCents, lineTotalCents: Math.round((quantityMilli * l.unitPriceCents) / 1000), vatRateBps: code.rateBps, vatCode: l.code };
  });
  const perCode = [...new Set(lines.map((l) => l.vatCode))].map((c) => {
    const code = BELGIAN_VAT_CODES.find((x) => x.code === c)!;
    const baseCents = lines.filter((l) => l.vatCode === c).reduce((a, l) => a + l.lineTotalCents, 0);
    return { code: c, rateBps: code.rateBps, mechanism: code.mechanism, baseCents, vatCents: Math.round((baseCents * code.rateBps) / 10_000), note: code.invoiceNote };
  });
  const subtotalCents = perCode.reduce((a, c) => a + c.baseCents, 0);
  const vatCents = perCode.reduce((a, c) => a + c.vatCents, 0);
  return {
    kind: 'invoice',
    number: '2026-0001',
    invoiceDate: '2026-03-02',
    deliveryDate: null,
    dueDate: '2026-04-01',
    reference: null,
    notes: null,
    seller: { name: 'Zaak & <Zoon> BV', addressLine1: 'Straat 1', addressLine2: null, postalCode: '3000', city: 'Leuven', countryCode: 'BE', vatId: 'BE0123456749', kvkNumber: null, enterpriseNumber: '0123456749', iban: 'BE68 5390 0754 7034', email: 'info@example.test', phone: null },
    buyer: { companyName: 'Klant NV', attention: null, addressLine1: 'Laan 2', addressLine2: 'bus 3', postalCode: '9000', city: 'Gent', countryCode: 'BE', vatId: 'BE0999999922', kvkNumber: null, enterpriseNumber: null },
    lines,
    vat: { perCode, credited: null },
    grids,
    subtotalCents,
    vatCents,
    totalCents: subtotalCents + vatCents,
    pdf: null,
    ...over,
  };
}

const EU_BUYER = { ...sample().buyer, countryCode: 'DE', vatId: 'DE123456789' };
const read = (v: EInvoice) => parseUbl(new TextEncoder().encode(buildUblInvoice(v)));
const xml = (v: EInvoice) => parseXml(buildUblInvoice(v));

describe('buildUblInvoice (BE65)', () => {
  it('reads back through our own reader with the same data', () => {
    const v = sample({ deliveryDate: '2026-02-27', reference: 'PO 7' }, [
      { code: 'V21', unitPriceCents: 1999, quantityMilli: 1500 },
      { code: 'V6', unitPriceCents: 333 },
    ]);
    const { invoice, sale } = read(v);
    expect(invoice).toMatchObject({
      creditNote: false,
      supplier: { name: 'Zaak & <Zoon> BV', vatId: 'BE0123456749', enterpriseNumber: '0123456749', countryCode: 'BE', iban: 'BE68539007547034' },
      buyer: { name: 'Klant NV', vatId: 'BE0999999922', enterpriseNumber: '0999999922', hasAddress: true },
      invoiceNumber: '2026-0001',
      invoiceDate: '2026-03-02',
      deliveryDate: '2026-02-27',
      dueDate: '2026-04-01',
      currency: 'EUR',
      totalCents: v.totalCents,
      amountDueCents: v.totalCents,
      vatLines: [
        { category: 'S', rateBps: 2100, baseCents: 2999, vatCents: 630 },
        { category: 'S', rateBps: 600, baseCents: 333, vatCents: 20 },
      ],
    });
    expect(sale.reference).toBe('PO 7');
    expect(sale.buyer).toEqual({ countryCode: 'BE', addressLine1: 'Laan 2', addressLine2: 'bus 3', postalCode: '9000', city: 'Gent' });
  });

  it.each([
    ['V21', 'S', null],
    ['V12', 'S', null],
    ['V6', 'S', null],
    ['V0', 'Z', null],
    ['VVERL', 'AE', 'VATEX-EU-AE'],
    ['VEUD', 'K', 'VATEX-EU-IC'],
    ['VEUG', 'K', 'VATEX-EU-IC'],
    ['VEXP', 'G', 'VATEX-EU-G'],
    ['VVRIJ', 'E', null],
    ['VGEEN', 'E', null],
  ])('%s is category %s', (code, category, reasonCode) => {
    const doc = xml(sample({ buyer: ['VEUD', 'VEUG'].includes(code) ? EU_BUYER : sample().buyer }, [{ code, unitPriceCents: 5000 }]));
    const c = child(doc, 'TaxTotal', 'TaxSubtotal', 'TaxCategory');
    expect(textAt(c, 'ID')).toBe(category);
    expect(textAt(c, 'TaxExemptionReasonCode')).toBe(reasonCode);
    // S and Z may not have a reason, the others must.
    expect(textAt(c, 'TaxExemptionReason') === null).toBe(['S', 'Z'].includes(category));
    expect(textAt(doc, 'InvoiceLine', 'Item', 'ClassifiedTaxCategory', 'ID')).toBe(category);
  });

  it('knows a category for every sales code of the chart', () => {
    for (const c of BELGIAN_VAT_CODES.filter((x) => x.direction === 'sales')) expect(() => buildUblInvoice(sample({}, [{ code: c.code, unitPriceCents: 100 }]))).not.toThrow();
  });

  it('adds codes with the same category and rate up to one subtotal', () => {
    const doc = xml(sample({ buyer: EU_BUYER }, [{ code: 'VEUD', unitPriceCents: 5000 }, { code: 'VEUG', unitPriceCents: 2500 }]));
    const rows = children(child(doc, 'TaxTotal'), 'TaxSubtotal');
    expect(rows).toHaveLength(1);
    expect(textAt(rows[0], 'TaxableAmount')).toBe('75.00');
    expect(textAt(rows[0], 'TaxCategory', 'TaxExemptionReason')).toMatch(/196.*39bis/);
  });

  it('writes a credit note with positive amounts and the invoice it credits', () => {
    const v = sample({ kind: 'credit_note', number: '2026-0002', dueDate: '2026-03-02' });
    v.vat.credited = { number: '2026-0001', invoiceDate: '2026-03-01' };
    const { invoice, sale } = read(v);
    expect(invoice).toMatchObject({ creditNote: true, totalCents: 12_100, invoiceNumber: '2026-0002' });
    expect(sale.creditedNumber).toBe('2026-0001');
    // A credit note asks for no payment.
    expect(child(xml(v), 'PaymentMeans')).toBeUndefined();
  });

  it('turns a negative price into a negative quantity', () => {
    const line = children(xml(sample({}, [{ code: 'V21', unitPriceCents: 10_000 }, { code: 'V21', unitPriceCents: -1050, quantityMilli: 2000 }])), 'InvoiceLine')[1];
    expect([textAt(line, 'InvoicedQuantity'), textAt(line, 'Price', 'PriceAmount'), textAt(line, 'LineExtensionAmount')]).toEqual(['-2.000', '10.50', '-21.00']);
  });

  it('writes amounts exactly', () => {
    const v = sample({}, [{ code: 'V0', unitPriceCents: 7 }, { code: 'V0', unitPriceCents: 900_719_925_474 }]);
    expect(children(xml(v), 'InvoiceLine').map((l) => textAt(l, 'LineExtensionAmount'))).toEqual(['0.07', '9007199254.74']);
  });

  it('uses the structured communication, the unit and the first line of a long description', () => {
    const doc = xml(sample({}, [{ code: 'V21', unitPriceCents: 100, unit: 'Uur', description: 'Advies\nTwee gesprekken' }, { code: 'V21', unitPriceCents: 100, unit: 'doos' }]));
    expect(textAt(doc, 'PaymentMeans', 'PaymentID')).toMatch(/^\+\+\+\d{3}\/\d{4}\/\d{5}\+\+\+$/);
    const [a, b] = children(doc, 'InvoiceLine');
    expect(child(a, 'InvoicedQuantity')?.attributes.unitCode).toBe('HUR');
    expect(child(b, 'InvoicedQuantity')?.attributes.unitCode).toBe('C62');
    expect([textAt(a, 'Item', 'Name'), textAt(a, 'Item', 'Description'), textAt(b, 'Item', 'Description')]).toEqual(['Advies', 'Advies\nTwee gesprekken', null]);
  });

  it('has one note with the legal text and the own notes', () => {
    const notes = children(xml(sample({ notes: 'Dank je <3\u0007' }, [{ code: 'VVRIJ', unitPriceCents: 100 }])), 'Note');
    expect(notes.map((n) => n.text)).toEqual(['Vrijgesteld van btw: artikel 44 van het Btw-wetboek\nDank je <3']);
  });

  it('carries the pdf', () => {
    const { pdf } = read(sample({ pdf: { filename: 'factuur-1.pdf', base64: btoa('%PDF-1.7 test') } }));
    expect(pdf?.filename).toBe('factuur-1.pdf');
    expect(new TextDecoder().decode(pdf?.bytes)).toBe('%PDF-1.7 test');
  });

  it.each([
    [{ countryCode: 'BE', vatId: 'BE0999999922' }, '0208', '0999999922'],
    [{ countryCode: 'BE', vatId: null, enterpriseNumber: '0999999922' }, '0208', '0999999922'],
    [{ countryCode: 'NL', vatId: 'NL123456789B01', kvkNumber: '12345678' }, '0106', '12345678'],
    [{ countryCode: 'NL', vatId: 'NL123456789B01' }, '9944', 'NL123456789B01'],
    [{ countryCode: 'DE', vatId: 'DE 123.456.789' }, '9930', 'DE123456789'],
    [{ countryCode: 'GR', vatId: 'EL123456789' }, '9933', 'EL123456789'],
  ])('addresses %o as %s:%s', (buyer, scheme, id) => {
    const e = child(xml(sample({ buyer: { ...sample().buyer, enterpriseNumber: null, ...buyer } })), 'AccountingCustomerParty', 'Party', 'EndpointID');
    expect([e?.attributes.schemeID, e?.text]).toEqual([scheme, id]);
  });

  it('refuses a customer without a number, and says so for a draft', () => {
    const buyer = { ...sample().buyer, vatId: null };
    expect(eInvoiceProblem(sample().buyer)).toBeNull();
    expect(eInvoiceProblem(buyer)).toMatch(/geen ondernemingsnummer of btw-nummer/);
    expect(eInvoiceProblem({ ...buyer, countryCode: 'US' })).toMatch(/geen adres/);
    expect(() => buildUblInvoice(sample({ buyer }))).toThrow(EInvoiceError);
  });

  it('refuses a VAT code it cannot place', () => {
    expect(() => buildUblInvoice(sample({ grids: new Map() }, [{ code: 'V0', unitPriceCents: 100 }]))).toThrow(/V0/);
  });
});
