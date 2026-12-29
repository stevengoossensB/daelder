import { describe, expect, it } from 'vitest';
import { documentRequest, mailtoLink } from './document-request';
import { INVOICE_LANGUAGES } from './invoice-language';

const payment = { company: 'Voorbeeld BV', vatId: 'BE0123456749', date: '2026-03-09', amountCents: 123456, reference: 'Bestelling 77' };

describe('documentRequest', () => {
  it.each([
    ['nl', 'Factuur gevraagd voor onze betaling van 09-03-2026', ['EUR 1.234,56', 'Omschrijving van de betaling: Bestelling 77', 'Voorbeeld BV (BE0123456749)']],
    ['en', 'Invoice requested for our payment of', ['EUR 1,234.56', 'Payment description: Bestelling 77']],
    ['de', 'Rechnung', ['1.234,56', 'Bestelling 77']],
    ['fr', 'Facture', ['1 234,56', 'Bestelling 77']],
  ] as const)('asks for the invoice in %s, with the facts of the payment', (language, subject, parts) => {
    const mail = documentRequest(language, payment);
    expect(mail.subject).toContain(subject);
    const body = mail.body.replace(/[\u00a0\u202f]/g, ' ');
    for (const p of parts) expect(body).toContain(p);
  });

  it.each(INVOICE_LANGUAGES)('leaves out what is not known in %s', (language) => {
    const { body } = documentRequest(language, { ...payment, vatId: null, reference: ' ' });
    expect(body).not.toMatch(/null|undefined|\(\)|Bestelling/);
    expect(body).not.toContain('\n\n\n');
    expect(body.endsWith('Voorbeeld BV')).toBe(true);
  });

  it('keeps the text of the bank on one line and short', () => {
    const { body } = documentRequest('nl', { ...payment, reference: `regel een\n\nregel   twee ${'x'.repeat(500)}` });
    expect(body).toContain('regel een regel twee');
    expect(body.length).toBeLessThan(900);
  });
});

describe('mailtoLink', () => {
  it('escapes everything, so that the text cannot add a recipient or header', () => {
    const link = mailtoLink('a&b@voorbeeld.be', { subject: 'Factuur & bon?', body: 'Dag\n&cc=ander@voorbeeld.be' });
    expect(link).toBe('mailto:a%26b%40voorbeeld.be?subject=Factuur%20%26%20bon%3F&body=Dag%0D%0A%26cc%3Dander%40voorbeeld.be');
    expect(mailtoLink(null, { subject: 'a', body: 'b' })).toBe('mailto:?subject=a&body=b');
  });
});
