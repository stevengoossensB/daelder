import { describe, expect, it } from 'vitest';
import { type InvoiceTextValues, fillInvoiceText, unknownPlaceholders } from './invoice-text';

const values: InvoiceTextValues = { language: 'nl', invoiceDate: '2026-01-15', dueDate: '2026-01-29', number: '2026-0007', customer: 'Klant BV', attention: 'Kim de Vries' };
const on = (invoiceDate: string, text: string) => fillInvoiceText(text, { ...values, invoiceDate });

describe('fillInvoiceText', () => {
  it('fills in every placeholder from the invoice', () => {
    const expected: Record<string, string> = {
      '{maand}': 'januari 2026',
      '{vorige_maand}': 'december 2025',
      '{volgende_maand}': 'februari 2026',
      '{kwartaal}': '1e kwartaal 2026',
      '{vorig_kwartaal}': '4e kwartaal 2025',
      '{jaar}': '2026',
      '{vorig_jaar}': '2025',
      '{volgend_jaar}': '2027',
      '{factuurnummer}': '2026-0007',
      '{factuurdatum}': '15-01-2026',
      '{vervaldatum}': '29-01-2026',
      '{klant}': 'Klant BV',
      '{contactpersoon}': 'Kim de Vries',
    };
    for (const [placeholder, text] of Object.entries(expected)) expect(fillInvoiceText(`Hosting ${placeholder}.`, values), placeholder).toBe(`Hosting ${text}.`);
  });

  it('follows the change of year in both directions, also on the last day of a month', () => {
    expect(on('2026-12-31', '{maand}, {vorige_maand}, {volgende_maand}')).toBe('december 2026, november 2026, januari 2027');
    // 31 March minus a month is February, not March again.
    expect(on('2026-03-31', '{vorige_maand}')).toBe('februari 2026');
    expect(on('2026-01-31', '{volgende_maand}')).toBe('februari 2026');
  });

  it('knows the quarter of every month', () => {
    const quarters = Array.from({ length: 12 }, (_, i) => on(`2026-${String(i + 1).padStart(2, '0')}-01`, '{kwartaal}')[0]);
    expect(quarters.join('')).toBe('111222333444');
    expect(on('2026-04-01', '{vorig_kwartaal}')).toBe('1e kwartaal 2026');
  });

  it('follows the language of the invoice, with the same names', () => {
    const text = fillInvoiceText('{maand}, {vorig_kwartaal}, {kwartaal}, {vervaldatum}', { ...values, language: 'en' });
    expect(text).toBe('January 2026, 4th quarter 2025, 1st quarter 2026, 29 January 2026');
  });

  it('leaves text without placeholders, and unknown ones, as typed', () => {
    for (const text of ['', 'Gewone tekst', 'json {"a": 1}', '{mand}', '{Maand}', '{ maand }', '{}', '{constructor}']) expect(fillInvoiceText(text, values)).toBe(text);
  });

  it('never fills in a placeholder that comes from a value', () => {
    expect(fillInvoiceText('Voor {klant}', { ...values, customer: '{factuurnummer} {maand}' })).toBe('Voor {factuurnummer} {maand}');
  });

  it('takes a value with a dollar sign literally', () => {
    expect(fillInvoiceText('Voor {klant}', { ...values, customer: "$& $1 $'" })).toBe("Voor $& $1 $'");
  });

  it('names the customer when there is no contact person, so that a salutation is never empty', () => {
    for (const attention of [null, '', ' ']) expect(fillInvoiceText('Beste {contactpersoon},', { ...values, attention })).toBe(`Beste ${values.customer},`);
  });
});

describe('unknownPlaceholders', () => {
  it('names what looks like a placeholder and is not one, once', () => {
    expect(unknownPlaceholders(['Hosting {mand} {maand}', '{mand} {Vorige maand}', null])).toEqual(['{mand}', '{Vorige maand}']);
  });
  it('is quiet about other text with braces', () => {
    expect(unknownPlaceholders(['{"a": 1}', '{}', '{123}', 'a { b', undefined])).toEqual([]);
  });
});
