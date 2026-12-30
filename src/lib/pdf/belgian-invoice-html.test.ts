import { describe, expect, it } from 'vitest';
import { type InvoiceView, renderInvoiceHtml } from './invoice-html';

// docs/beslissingen-belgie.md BE9 and BE63. Names and numbers are invented.

const view = (over: Partial<InvoiceView> = {}, buyerCountry = 'BE'): InvoiceView => ({
  language: 'nl', kind: 'invoice', status: 'final', number: '2026-0042', invoiceDate: '2026-06-15', deliveryDate: null, dueDate: '2026-07-15', reference: null, notes: null,
  seller: {
    name: 'Voorbeeld BV', addressLine1: 'Teststraat 1', addressLine2: null, postalCode: '2000', city: 'Antwerpen', countryCode: 'BE', kvkNumber: null, bookkeepingCountry: 'BE',
    enterpriseNumber: '0999999922', legalForm: 'company', vatId: 'BE0999999922', iban: 'BE68539007547034', bic: 'GKCCBEBB', email: null, phone: null, invoiceFooter: null, logoDocumentId: null, paymentQr: true,
  },
  buyer: { companyName: 'Klant', attention: null, addressLine1: null, addressLine2: null, postalCode: null, city: null, countryCode: buyerCountry, vatId: 'BE0876543270', kvkNumber: null, enterpriseNumber: '0876543270' },
  lines: [{ description: 'Werk', quantityMilli: 1000, unit: null, unitPriceCents: 10000, lineTotalCents: 10000, vatRateBps: 0, vatCode: 'VVERL' }],
  vat: { perCode: [{ code: 'VVERL', name: 'Verkoop medecontractant, btw verlegd', rateBps: 0, mechanism: 'none', baseCents: 10000, vatCents: 0, note: 'Verlegging van heffing. Meer uitleg.' }], credited: null },
  subtotalCents: 10000, vatCents: 0, totalCents: 10000,
  ...over,
});

describe('a Belgian invoice', () => {
  it('in Dutch has the enterprise number, the marked reason and the structured communication', () => {
    const html = renderInvoiceHtml(view());
    for (const t of ['RPR 0999.999.922', 'Ondernemingsnr. 0876.543.270', 'Btw-nummer: BE0999999922', '0%*', 'Zonder btw* over EUR 100,00', '* Verlegging van heffing. Meer uitleg.', 'Btw-nummer afnemer: BE0876543270', 'met als mededeling <strong>+++']) expect(html, t).toContain(t);
    for (const t of ['KVK', 'Btw-id', '(btw verlegd)', 'onder vermelding', 'België', 'GKCCBEBB']) expect(html, t).not.toContain(t);
    expect(html).toContain('<svg');
  });

  it('in French uses the Belgian words and keeps the Dutch reason', () => {
    const html = renderInvoiceHtml(view({ language: 'fr' }));
    for (const t of ['RPM 0999.999.922', 'Total HTVA', '* Autoliquidation. Verlegging van heffing.', 'avec la communication <strong>+++']) expect(html, t).toContain(t);
    expect(html).not.toContain('Montant HT<');
    expect(renderInvoiceHtml(view({ language: 'fr', kind: 'credit_note' }))).toContain('<h1>Note de crédit</h1>');
  });

  it('for a customer abroad shows the BIC and names the country', () => {
    const html = renderInvoiceHtml(view({ language: 'en' }, 'DE'));
    for (const t of ['BIC: GKCCBEBB', 'Germany', 'RPR 0999.999.922', 'quoting <strong>+++', '* Reverse charge. Verlegging']) expect(html, t).toContain(t);
  });

  it('asks for the invoice number on a draft', () => {
    expect(renderInvoiceHtml(view({ status: 'draft', number: null }))).toContain('met als mededeling <strong>het factuurnummer</strong>');
  });

  it('has the payment link next to the Belgian payment line (BE85)', () => {
    const html = renderInvoiceHtml({ ...view({ language: 'fr' }), paymentLink: 'https://betalen.example/1' });
    expect(html).toMatch(/class="qr".*avec la communication <strong>\+\+\+.*<a href="https:\/\/betalen\.example\/1">Payer en ligne sur betalen\.example/s);
  });
});
