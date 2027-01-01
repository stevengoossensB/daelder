import { describe, expect, it } from 'vitest';
import { EXTRA_LANGUAGES, INVOICE_LANGUAGES, countryName, formatInvoiceAmount, formatInvoiceDate, formatInvoiceQuantity, formatInvoiceRate, invoiceLabels, languageChoices, monthAndYear, quarterAndYear, vatCodeLabel, vatNote } from './invoice-language';
import { STANDARD_VAT_CODES } from './seed-data';
import { formatEuro } from './money';
import { formatDateNl, formatQuantity } from './sales-invoice';
import { isReverseCharged } from './vat';

describe('amounts, quantities and dates per language', () => {
  it('writes Dutch as the rest of the app does', () => {
    for (const c of [0, 1, -5, 123456, -123456789]) expect(formatInvoiceAmount('nl', c)).toBe(formatEuro(c));
    for (const q of [1000, 1500, -2125]) expect(formatInvoiceQuantity('nl', q)).toBe(formatQuantity(q));
    expect(formatInvoiceDate('nl', '2026-04-03')).toBe(formatDateNl('2026-04-03'));
  });

  it('swaps the separators in English and writes the month out', () => {
    expect(formatInvoiceAmount('en', 123456789)).toBe('EUR 1,234,567.89');
    expect(formatInvoiceAmount('en', -5)).toBe('EUR -0.05');
    expect(formatInvoiceQuantity('en', 1500)).toBe('1.5');
    // 03/04/2026 would be 4 March to some readers.
    expect(formatInvoiceDate('en', '2026-04-03')).toBe('3 April 2026');
    expect(formatInvoiceRate('nl', 550)).toBe('5,5%');
    expect(formatInvoiceRate('en', 550)).toBe('5.5%');
    expect(formatInvoiceRate('en', 2100)).toBe('21%');
  });

  it('writes German and French as their readers do', () => {
    const nb = (t: string) => t.replaceAll('_', '\u00a0');
    expect(formatInvoiceAmount('de', 123456789)).toBe(nb('1.234.567,89_EUR'));
    expect(formatInvoiceAmount('fr', 123456789)).toBe(nb('1_234_567,89_EUR'));
    expect([formatInvoiceAmount('de', -5), formatInvoiceAmount('fr', -5)]).toEqual([nb('-0,05_EUR'), nb('-0,05_EUR')]);
    expect([formatInvoiceQuantity('de', 1500), formatInvoiceQuantity('fr', -2125)]).toEqual(['1,5', '-2,125']);
    expect([formatInvoiceRate('de', 550), formatInvoiceRate('fr', 2100)]).toEqual([nb('5,5_%'), nb('21_%')]);
    expect([formatInvoiceDate('de', '2026-03-01'), formatInvoiceDate('fr', '2026-03-01'), formatInvoiceDate('fr', '2026-08-31')]).toEqual(['1. März 2026', '1er mars 2026', '31 août 2026']);
    expect([0, 3].map((q) => quarterAndYear('de', q, 2026))).toEqual(['1. Quartal 2026', '4. Quartal 2026']);
    expect([0, 3].map((q) => quarterAndYear('fr', q, 2026))).toEqual(['1er trimestre 2026', '4e trimestre 2026']);
  });

  it('has twelve different months in every language', () => {
    for (const language of INVOICE_LANGUAGES) expect(new Set(Array.from({ length: 12 }, (_, m) => monthAndYear(language, m, 2026))).size).toBe(12);
  });

  it('names every country, and keeps a code it does not know', () => {
    expect([countryName('nl', 'PL'), countryName('en', 'PL')]).toEqual(['Polen', 'Poland']);
    expect([countryName('nl', 'CZ'), countryName('en', 'GB')]).toEqual(['Tsjechië', 'United Kingdom']);
    expect([countryName('de', 'NL'), countryName('fr', 'NL')]).toEqual(['Niederlande', 'Pays-Bas']);
    expect(countryName('en', 'QQ')).toBe('QQ');
  });
});

describe('VAT texts', () => {
  it('always prints "btw verlegd", in every language (Wet OB art. 35a lid 1 onder m)', () => {
    for (const language of INVOICE_LANGUAGES) expect(vatNote(language, 'Btw verlegd')?.toLowerCase()).toContain('btw verlegd');
    expect(vatNote('en', 'Btw verlegd')).toBe('Reverse charge (btw verlegd)');
    // Word for word from Directive 2010/45/EU, which adds 11a to article 226 of the VAT directive.
    expect(vatNote('de', 'Btw verlegd')).toBe('Steuerschuldnerschaft des Leistungsempfängers (btw verlegd)');
    expect(vatNote('fr', 'Btw verlegd')).toBe('Autoliquidation (btw verlegd)');
    for (const language of INVOICE_LANGUAGES) {
      expect(vatNote(language, null)).toBeNull();
      expect(vatNote(language, 'Eigen tekst')).toBe('Eigen tekst');
      // The VAT ids of both are printed only when the printed text still says that it is reverse charged.
      expect(isReverseCharged(vatNote(language, 'Btw verlegd'))).toBe(true);
    }
  });

  it('adds "btw verlegd" to words of the user that say the same without it, and leaves the rest alone', () => {
    for (const language of INVOICE_LANGUAGES) {
      expect(vatNote(language, 'Reverse charge')).toBe('Reverse charge (btw verlegd)');
      expect(vatNote(language, 'Autoliquidation')).toBe('Autoliquidation (btw verlegd)');
      for (const own of ['Btw verlegd naar afnemer', 'De btw is verlegd', 'Verlegde btw', 'Reverse charge / btw verlegd']) expect(vatNote(language, own)).toBe(own);
    }
    expect(vatNote('de', 'Btw verlegd.')).toBe('Steuerschuldnerschaft des Leistungsempfängers (btw verlegd)');
    expect(vatNote('nl', 'Btw verlegd')).toBe('Btw verlegd');
  });

  it('translates the standard text about the exemption, and leaves words of the user alone (B235)', () => {
    expect(INVOICE_LANGUAGES.map((l) => vatNote(l, 'Vrijgesteld van btw'))).toEqual(['Vrijgesteld van btw', 'Exempt from VAT', 'Steuerfrei', 'Exonéré de TVA']);
    expect(vatNote('en', ' vrijgesteld van btw. ')).toBe('Exempt from VAT');
    for (const own of ['Vrijgesteld onderwijs', 'Vrijgesteld van btw, artikel 11']) expect(vatNote('en', own)).toBe(own);
  });

  it('has a name in every other language for every sales code whose name is printed', () => {
    for (const c of STANDARD_VAT_CODES.filter((c) => c.direction === 'sales' && c.mechanism !== 'charged' && !c.invoiceNote)) {
      expect(vatCodeLabel('nl', c.name)).toBe(c.name);
      for (const language of EXTRA_LANGUAGES) expect(vatCodeLabel(language, c.name), `${language} ${c.code}`).not.toBe(c.name);
    }
    for (const name of ['Eigen code', 'constructor']) expect(vatCodeLabel('en', name)).toBe(name);
  });

  it('calls a rate reverse charged only when the text of the code says so', () => {
    for (const note of ['Btw verlegd', 'btw verlegd ', 'Reverse charge', 'Steuerschuldnerschaft des Leistungsempfängers', 'Autoliquidation']) expect(isReverseCharged(note), note).toBe(true);
    for (const note of [null, undefined, '', 'Vrijgesteld', 'Margeregeling']) expect(isReverseCharged(note)).toBe(false);
  });
});

describe('labels', () => {
  const fill = (v: unknown): string => {
    if (typeof v !== 'function') return String(v);
    return v.length === 1 ? String(v({ amount: 'A1', date: 'D1', iban: 'I1', name: 'N1', number: 'F1' })) : String(v('X1', 'Y1'));
  };

  it('are all there, and keep everything that is filled in', () => {
    const sizes = INVOICE_LANGUAGES.map((language) => {
      const l = invoiceLabels(language);
      expect(Object.values(l).every((v) => fill(v).trim() !== '')).toBe(true);
      for (const part of ['A1', 'D1', 'I1', 'N1', 'F1']) expect(fill(l.pay), language).toContain(part);
      for (const f of [l.credits, l.vatOver, l.withoutVatOver]) expect(f('X1', 'Y1'), language).toMatch(/X1.*Y1/);
      expect(l.pay({ amount: 'A1', date: 'D1', iban: null, name: 'N1', number: 'F1' })).not.toMatch(/null|N1/);
      for (const name of [l.filename, l.creditNoteFilename]) expect(name).toMatch(/^[a-z-]+$/);
      return Object.keys(l).length;
    });
    expect(new Set(sizes).size).toBe(1);
  });

  it('leave no Dutch behind in another language', () => {
    for (const language of EXTRA_LANGUAGES) expect(Object.values(invoiceLabels(language)).map(fill).join(' '), language).not.toMatch(/\b(factuur|btw|klant|bedrag|totaal|graag|omschrijving|aantal)\b/i);
  });
});

it('offers the languages that are on, and the one that is there already', () => {
  expect(languageChoices([])).toEqual(['nl']);
  expect(languageChoices(['fr', 'en'])).toEqual(['nl', 'en', 'fr']);
  expect(languageChoices([], 'de')).toEqual(['nl', 'de']);
  expect(languageChoices(['de'], 'de')).toEqual(['nl', 'de']);
});
