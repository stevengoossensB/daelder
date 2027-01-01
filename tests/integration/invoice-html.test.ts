import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_CODES } from '../../src/core/seed-data';
import { saleHasRate } from '../../src/core/vat';
import { type InvoiceView, renderInvoiceHtml } from '../../src/lib/pdf/invoice-html';

// PLAN.md fase 27, punt 6 (B235): the VAT column of the lines.

const address = { addressLine1: 'Kanaalweg 1', addressLine2: null, postalCode: '3526 KL', city: 'Utrecht', countryCode: 'NL', kvkNumber: '12345678' };

/** The VAT cell of an invoice with one line. `stored`: made final since the snapshot tells whether there is a rate. */
function vatCell(code: string, stored: boolean, language: InvoiceView['language'] = 'nl'): string {
  const d = STANDARD_VAT_CODES.find((c) => c.code === code)!;
  const html = renderInvoiceHtml({
    language, kind: 'invoice', status: 'final', number: '2026-0001', invoiceDate: '2026-06-15', deliveryDate: null, dueDate: '2026-06-29', reference: null, notes: null,
    seller: { ...address, name: 'Studio', vatId: 'NL123456789B01', iban: null, email: null, phone: null, invoiceFooter: null, logoDocumentId: null },
    buyer: { ...address, companyName: 'Klant', attention: null, vatId: null },
    lines: [{ description: 'Werk', quantityMilli: 1000, unit: null, unitPriceCents: 10000, lineTotalCents: 10000, vatRateBps: d.rateBps, vatCode: code }],
    vat: { perCode: [{ code, name: d.name, rateBps: d.rateBps, mechanism: d.mechanism, baseCents: 10000, vatCents: 0, note: d.invoiceNote, ...(stored ? { hasRate: saleHasRate(d) } : {}) }], credited: null },
    subtotalCents: 10000, vatCents: 0, totalCents: 10000,
  });
  return [...html.matchAll(/<td class="num">([^<]*)<\/td>/g)][2]![1]!;
}

describe('the VAT column of an invoice (B235)', () => {
  it.each([
    ['V21', '21%', '21%'],
    ['V9', '9%', '9%'],
    ['V0', '0%', '0%'],
    ['VVERL', '-', '0% verlegd'],
    ['VEUD', '-', '0% verlegd'],
    ['VVRIJ', '-', '0%'],
    ['VGEEN', '-', '0%'],
  ])('%s prints %s, and %s from a snapshot of before', (code, now, before) => {
    expect(vatCell(code, true)).toBe(now);
    expect(vatCell(code, false)).toBe(before);
  });

  it('is the same in another language', () => {
    expect([vatCell('VEUD', true, 'en'), vatCell('VEUD', false, 'en'), vatCell('V0', true, 'en')]).toEqual(['-', '0% reverse charge', '0%']);
  });
});
