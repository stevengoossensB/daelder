import { describe, expect, it } from 'vitest';
import { type Reading, parseReading, proposePurchase } from './purchase';
import { type TextItem, ibansIn, readPurchaseText, textLines } from './purchase-text';
import { STANDARD_VAT_CODES } from './seed-data';
import { vatCodeMap } from './vat';

/** Invented documents, never from fixtures/. Two or more spaces start a new column, at the place it has in the text. */
function items(text: string): TextItem[] {
  return text.split('\n').flatMap((line, row) =>
    [...line.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ page: 1, x: m.index * 5, y: 800 - row * 12, width: m[0].length * 5, height: 10, text: m[0] })),
  );
}
const ME = { names: ['Testbedrijf', 'Testbedrijf Holding B.V.'], vatId: 'NL000000000B01', kvkNumber: '87654321', iban: 'NL20INGB0001234567', postalCode: null };
const read = (text: string, suppliers: string[] = []) => readPurchaseText(textLines(items(text)), ME, suppliers);
function must(text: string, suppliers: string[] = []): Reading {
  const r = read(text, suppliers);
  if (!r) throw new Error('nothing read');
  return r;
}
const codes = vatCodeMap(STANDARD_VAT_CODES);
function booked(text: string) {
  const r = parseReading(must(text));
  if (!r.ok) throw new Error(r.error);
  const p = proposePurchase({ extraction: r.value, remembered: null, codes, accounts: { fallbackExpense: 'KOSTEN', prepayment: 'VOORUIT' } });
  return { rows: p.lines.map((l) => [l.vatCode, l.amountCents, l.vatCents ?? null]), warnings: p.warnings.map((w) => w.code) };
}

const INVOICE = `
Voorbeeld Hosting B.V.                              Factuur
Voorbeeldstraat 1                                   KVK 12345678
1234 AB Utrecht                                     Btw-id NL000099998B57
                                                    IBAN NL91 ABNA 0417 1643 00
Testbedrijf
Teststraat 2

Factuurnummer   Factuurdatum   Vervaldatum
F-2026-001      02-03-2026     16-03-2026

Omschrijving                 Aantal    Prijs       Bedrag
Hosting maart                2         50,00       100,00

                                       Subtotaal   100,00
                                       21% btw     21,00
                                       Totaal      121,00

Te betalen voor 16 maart 2026 op NL91 ABNA 0417 1643 00`;

describe('IBANs in a text', () => {
  it('finds them with and without spaces, also next to words and on another line', () => {
    expect(ibansIn('Betaal op NL91 ABNA 0417 1643 00 t.n.v. Test\nof NL20INGB0001234567.')).toEqual(['NL91ABNA0417164300', 'NL20INGB0001234567']);
  });

  it('a number with a typing error, or none, is not one', () => {
    for (const text of ['', 'Bedankt voor je opdracht', 'NL92 ABNA 0417 1643 00']) expect(ibansIn(text), text).toEqual([]);
  });
});

describe('reading the text of a purchase invoice', () => {
  it('a Dutch invoice: every field that is on it', () => {
    expect(must(INVOICE)).toEqual({
      document_type: 'invoice',
      supplier: { name: 'Voorbeeld Hosting B.V.', vat_id: 'NL000099998B57', kvk_number: '12345678', country_code: 'NL', iban: 'NL91ABNA0417164300' },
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
      description: '',
    });
    expect(booked(INVOICE)).toEqual({ rows: [['I21', 10000, 2100]], warnings: [] });
  });

  it('two rates', () => {
    const text = `Factuur 2026-17\nKvK 12345678\nDatum: 5 mei 2026\nBtw     Over       Bedrag\n21%     1.000,00   210,00\n9%      50,00      4,50\nTotaal incl. btw   € 1.264,50`;
    expect(must(text)).toMatchObject({ invoice_number: '2026-17', invoice_date: '2026-05-05', total_amount: '1264.50' });
    expect(booked(text)).toEqual({ rows: [['I21', 100000, 21000], ['I9', 5000, 450]], warnings: [] });
  });

  it('VAT without the amount before VAT next to it', () => {
    expect(must('Kassabon\nKvK 12345678\nTotaal 12,10\nWaarvan 21% btw 2,10')).toMatchObject({ total_amount: '12.10', vat_lines: [{ rate_percent: '21', base_amount: '10.00', vat_amount: '2.10' }] });
  });

  it('does not take the total of one line for the total of the document', () => {
    const text = 'Artikel   Excl     Btw     Incl\nA   10,00   2,10   12,10\nB   100,00   0,00   100,00\nTotaal   112,10';
    expect(must(text)).toMatchObject({ total_amount: '112.10', vat_lines: [] });
  });

  it('the header of a column with totals per line is not the label of the total of the document', () => {
    const text = (header: string, end: string) =>
      `KvK 12345678\nArtikel      Excl       Btw       ${header}\nHosting      100,00     21,00     121,00\nDomein       10,00      2,10      12,10\n\nSubtotaal    110,00\nBtw 21%      23,10\n${end}   133,10`;
    for (const header of ['Totaal incl. btw', 'Totaalbedrag', 'Total amount', 'Totaal']) {
      for (const end of ['Totaal', 'Totaal incl. btw', 'Te betalen', 'IBAN NL91 ABNA 0417 1643 00   Totaal']) {
        expect(booked(text(header, end)), `${header} / ${end}`).toEqual({ rows: [['I21', 11000, 2310]], warnings: [] });
      }
    }
  });

  it('the same header without VAT on the document leaves the total open', () => {
    expect(must('Factuur 5\nArtikel      Aantal     Totaalbedrag\nHosting      1          121,00\nDomein       1          12,10\nTotaal   133,10')).toMatchObject({ total_amount: null });
  });

  it('totals of parts of the document that all add up: the user chooses', () => {
    const text = 'Factuur 5\nKvK 12345678\nHosting   100,00   21,00\nTotaal hosting   121,00\nDomein   10,00   2,10\nTotaal domein   12,10\nSubtotaal   110,00\nBtw 21%   23,10\nTotaal   133,10';
    expect(must(text)).toMatchObject({ total_amount: null, vat_lines: [] });
  });

  it('a total that is only a part of a larger one on the document stays open', () => {
    const items = 'Factuur 5\nKvK 12345678\nArtikel      Excl       Btw       Totaal incl. btw\nHosting      100,00     21,00     121,00\nDomein       10,00      2,10      12,10\n';
    const end = (label: string) => `\nNetto   110,00\nBtw 21%     23,10\n${label}   133,10`;
    // The total of the document has a label that the app does not know, or none, or stands under it without its VAT.
    const texts = [...['Eindbedrag', 'Bedrag incl. btw', 'Saldo'].map((l) => items + end(l)), `${items}             110,00     23,10     133,10`, `${items}\nTotaal\n133,10`];
    // The total of one group stands next to its label, the total of the document under it.
    const group = 'Factuur 5\nKvK 12345678\nHosting   100,00   21,00\nTotaal hosting   121,00\n';
    texts.push(`${group}Domein   10,00   2,10   12,10\n\nExcl. btw   Btw 21%   Totaal incl. btw\n110,00      23,10     133,10`);
    texts.push(`${group}Domein   10,00\nBtw 21%   23,10\nSubtotaal   110,00\nTotaal te betalen\n133,10`);
    // The same with two rates.
    texts.push(`${group}Boek   10,00   0,90   10,90\n\nExcl. btw   Btw 21%   Btw 9%   Totaal incl. btw\n110,00      21,00     0,90     131,90`);
    for (const text of texts) expect(must(text), text).toMatchObject({ total_amount: null, vat_lines: [] });
  });

  it('one item under the header, with or without a total below it', () => {
    const text = 'KvK 12345678\nArtikel      Excl       Btw 21%   Totaal incl. btw\nHosting      100,00     21,00     121,00';
    for (const end of ['', '\n\nSubtotaal   100,00\nBtw 21%     21,00\nTotaal      121,00']) expect(booked(text + end), end).toEqual({ rows: [['I21', 10000, 2100]], warnings: [] });
  });

  it('the VAT behind the total is not the total', () => {
    for (const total of ['€ 121,00 waarvan btw € 21,00', '€ 121,00 (incl. € 21,00 btw)', '121,00   waarvan btw   21,00']) expect(must(`Factuur 9\nTotaal ${total}`), total).toMatchObject({ total_amount: '121.00' });
    // An amount that the app cannot read stands in front of it.
    for (const total of ['€ 1250,- waarvan btw € 216,94', '€ 1.250   216,94', '€ 1250   btw 216,94', 'waarvan btw 21,00']) expect(must(`Factuur 9\nTotaal ${total}`), total).toMatchObject({ total_amount: null });
  });

  it('a total before VAT is not the total', () => {
    expect(must('Totaal excl. btw   100,00\nTotaal btw   21,00\nTotaal incl. btw   121,00')).toMatchObject({ total_amount: '121.00' });
    expect(must('Totaal excl. btw   Btw     Totaal incl. btw\n100,00             21,00   121,00')).toMatchObject({ total_amount: '121.00' });
  });

  it('two different end amounts: the user chooses', () => {
    const text = 'Invoice 77\nInvoice date: 2026-04-01\nTotal (incl. tax)   121.00\nCredit   -21.00\nAmount due   100.00';
    expect(must(text)).toMatchObject({ total_amount: null, vat_lines: [], invoice_date: '2026-04-01', invoice_number: '77' });
    expect(booked(text).rows).toEqual([['I21', 0, null]]);
  });

  it('a settled prepayment, when everything adds up', () => {
    const text = 'Factuur 5\nKvK 12345678\nSubtotaal   200,00\nBtw 21%   42,00\nSubtotaal (incl. btw)   242,00\nVerrekende aanbetaling   -92,00\nFactuurbedrag   150,00';
    expect(must(text)).toMatchObject({ total_amount: '242.00', amount_due: '150.00', vat_lines: [{ rate_percent: '21', base_amount: '200.00', vat_amount: '42.00' }] });
    expect(booked(text)).toEqual({ rows: [['I21', 20000, 4200], ['IGEEN', -9200, null]], warnings: ['prepayment_settled'] });
    // Without the settlement on it, or when it is the VAT that is taken off, it is not certain.
    expect(must(text.replace(/\n.*aanbetaling.*/, ''))).toMatchObject({ total_amount: null, amount_due: null });
    expect(must('Factuur 5\nBedrag   100,00\nBtw 21%   21,00\nTotaal   121,00\nTe betalen   100,00')).toMatchObject({ total_amount: null });
  });

  it('VAT that does not belong to the total makes the total uncertain', () => {
    expect(must('Factuur 5\nBtw 21%   42,00\nTotaal   150,00')).toMatchObject({ total_amount: null, vat_lines: [] });
  });

  it('an invoice that is already paid keeps its total', () => {
    expect(must('Total   € 121.00\nPaid by card   121.00\nAmount due   0.00')).toMatchObject({ total_amount: '121.00' });
  });

  it('a total without VAT is proposed without deduction', () => {
    expect(booked('Bon 12\nTotaal   30,00').warnings).toEqual(['vat_not_found']);
  });

  it('a credit note gets negative lines, with or without minus signs on the paper', () => {
    for (const minus of ['', '-']) {
      const text = `Creditfactuur C-12\nKvK 12345678\nSubtotaal   ${minus}100,00\nBtw 21%   ${minus}21,00\nTotaal   ${minus}121,00`;
      expect(must(text)).toMatchObject({ document_type: 'credit_note', invoice_number: 'C-12', total_amount: '121.00' });
      expect(booked(text)).toEqual({ rows: [['I21', -10000, -2100]], warnings: [] });
    }
  });

  it('an invoice that mentions a credit note is not a credit note, and is left to the user', () => {
    const text = (first: string, second: string) => `${first}\nBTW NL000099998B57\n${second}\nSubtotaal   100,00\nBTW 21%   21,00\nTotaal   121,00`;
    expect(must(text('Factuur 2026-9', 'Creditnota 2025-17: zie bijlage'))).toMatchObject({ document_type: 'invoice', total_amount: null, vat_lines: [] });
    for (const title of ['Factuurnummer   2026-9', 'Verkoopfactuur 2026-9', 'Tax invoice 2026-9', 'Nota 2026-9']) {
      expect(must(text(title, 'Creditnota 2025-17 verrekend')), title).toMatchObject({ document_type: 'invoice', total_amount: null });
    }
    expect(must(text('Creditnota 2025-17', 'Factuur 2026-9'))).toMatchObject({ document_type: 'credit_note', total_amount: '121.00' });
  });

  it('an invoice below zero is left to the user', () => {
    expect(must('Factuur 12\nSubtotaal   -100,00\nBtw 21%   -21,00\nTotaal   -121,00')).toMatchObject({ total_amount: null });
  });
});

describe('VAT that is not simply Dutch VAT', () => {
  it('reverse charge, in the Netherlands and from another EU country', () => {
    expect(booked('Btw NL000099998B57\nBtw verlegd\nTotaal   100,00').rows).toEqual([['IVERL', 10000, null]]);
    expect(booked('Invoice\nVAT IE1234567FA\nReverse charge\nTotal   € 100.00').rows).toEqual([['IEUD', 10000, null]]);
    expect(booked('Rechnung\nUSt-IdNr. DE 123456789\nSteuerschuldnerschaft des Leistungsempfängers\nTotal   € 100,00').rows).toEqual([['IEUD', 10000, null]]);
  });

  it('goods that were sent from another EU country', () => {
    expect(booked('Rechnung 8\nUSt-IdNr. DE123456789\nLieferadresse: Utrecht 1234 ZZ\nGesamtbetrag   € 100,00').rows).toEqual([['IEUG', 10000, null]]);
  });

  it('a number on the line below the VAT id is not a second one', () => {
    const text = 'Rechnung 8\nTVA : FR 12345678901\nWEEE-Reg.-Nr. DE 87654321\nLieferadresse: Utrecht\nGesamtbetrag   € 100,00';
    expect(must(text).supplier).toMatchObject({ vat_id: 'FR12345678901', country_code: 'FR' });
    expect(booked(text).rows).toEqual([['IEUG', 10000, null]]);
    // Without a label on its own line, the one above counts.
    expect(must('Rechnung 8\nUSt-IdNr.\nDE123456789\nGesamtbetrag   € 100,00').supplier.vat_id).toBe('DE123456789');
  });

  it('two foreign VAT ids: which country is unknown, so it asks for a look', () => {
    const text = 'Rechnung 8\nUSt-IdNr. DE123456789\nTVA FR12345678901\nGesamtbetrag   € 100,00';
    expect(must(text).supplier).toMatchObject({ vat_id: null, country_code: null });
    expect(booked(text).warnings).toContain('vat_not_found');
  });

  it('a standard sentence about reverse charge does not beat the VAT on the invoice', () => {
    expect(booked(`${INVOICE}\nBij levering in de EU geldt: btw verlegd.`).rows).toEqual([['I21', 10000, 2100]]);
  });

  it('reverse charge next to VAT that does not add up is left to the user', () => {
    expect(must('Btw NL000099998B57\nBtw 21%   21,00\nBtw verlegd\nTotaal   300,00')).toMatchObject({ total_amount: null });
  });

  it('21% of another country is not deducted', () => {
    expect(booked('Factuur 9\nBTW BE 0123.456.789\nSubtotaal   100,00\nBtw 21%   21,00\nTotaal   121,00')).toEqual({ rows: [['IGEEN', 12100, null]], warnings: ['foreign_vat'] });
    // With a Dutch VAT id on it, it is Dutch VAT.
    expect(booked('Factuur 9\nBTW BE 0123.456.789\nBTW NL000099998B57\nSubtotaal   100,00\nBtw 21%   21,00\nTotaal   121,00').rows).toEqual([['I21', 10000, 2100]]);
  });

  it.each([
    ['Spain', 'CIF: B12345678\nBase imponible   100,00\nIVA 21%   21,00\nTotal   121,00 €'],
    ['Czechia', 'DIČ: CZ12345678\nZáklad   100,00\nDPH 21%   21,00\nTotal   121,00 EUR'],
    ['Belgium', 'Ondernemingsnummer BE 0123.456.789\nSubtotaal   100,00\nBTW 21%   21,00\nTotaal   121,00'],
    ['only the VAT id of the buyer', 'Uw btw-nummer NL000000000B01\nSubtotaal   100,00\nBTW 21%   21,00\nTotaal   121,00'],
    ['no id at all', 'Subtotaal   100,00\nBTW 21%   21,00\nTotaal   121,00'],
  ])('VAT without proof that it is Dutch is not deducted, and the user is asked to look: %s', (_, text) => {
    const { rows, warnings } = booked(`Factuur 9\n${text}`);
    expect(rows).toEqual([['IGEEN', 12100, null]]);
    expect(warnings).toHaveLength(1);
  });

  it('a VAT id that the document calls the one of the customer is not of the supplier', () => {
    const text = 'Factuur 9\nUw btw-nummer: NL000000000B01\nSubtotaal   100,00\nBTW 21%   21,00\nTotaal   121,00';
    expect(readPurchaseText(textLines(items(text)), { ...ME, vatId: null }, [])).toMatchObject({ supplier: { vat_id: null }, vat_lines: [] });
  });

  it('the VAT id of the customer, in other words', () => {
    const own = { ...ME, vatId: null };
    const text = (id: string) => textLines(items(`Factuur 9\n${id}\nSubtotaal   100,00\nBTW 21%   21,00\nTotaal   121,00`));
    expect(readPurchaseText(text('BTW BE0123456789\nBTW-nummer klant: NL000000000B01'), own, [])).toMatchObject({ supplier: { country_code: 'BE' }, vat_treatment: 'foreign_vat', vat_lines: [] });
    // Not in the settings and without a word that says whose it is: then the foreign one counts.
    expect(readPurchaseText(text('BTW BE0123456789\nBTW NL000000000B01'), own, [])).toMatchObject({ vat_treatment: 'foreign_vat', vat_lines: [] });
    // A customer number in front of the VAT id of the supplier.
    expect(readPurchaseText(text('Uw klantnummer 123 BTW NL000099998B57'), own, [])).toMatchObject({ supplier: { vat_id: 'NL000099998B57' }, vat_lines: [{ vat_amount: '21.00' }] });
  });

  it('another rate of another country', () => {
    expect(booked('Rechnung 9\nUSt-IdNr. DE123456789\nNetto   100,00\nUSt 19%   19,00\nTotal   € 119,00')).toEqual({ rows: [['IGEEN', 11900, null]], warnings: ['foreign_vat'] });
  });

  it('VAT with a one-stop-shop number (EU...) is not deducted: that is VAT for a consumer', () => {
    expect(booked('Invoice 9\nVAT EU372000041\nSubtotal   100.00\nVAT 21%   21.00\nTotal   € 121.00')).toEqual({ rows: [['IGEEN', 12100, null]], warnings: ['vat_not_found'] });
  });
});

describe('currency', () => {
  it.each([
    ['USD', 'Total   $100.00'],
    ['USD', 'Total   USD 100.00'],
    ['GBP', 'Total   £100.00'],
    ['EUR', 'Prijzen in EUR\nTotaal   100,00'],
    ['EUR', 'Totaal   100,00'],
    ['CHF', 'All prices in CHF\nTotal   100.00'],
    ['CAD', 'Total   CA$100.00'],
    ['BRL', 'Total   R$ 100,00'],
    ['INR', 'Total   100.00 INR'],
    ['CAD', 'Total   $100.00 CAD'],
    ['MXN', 'Total   $100.00 MXN'],
    ['EUR', 'Invoice 3\nVAT NL000099998B57\nTotal   100.00'],
  ])('%s', (currency, text) => expect(must(text)).toMatchObject({ currency, total_amount: '100.00' }));

  it('two currencies without one at the total: no total', () => {
    expect(must('Factuur 3\n€ 92,00 of $ 100,00\nTotaal   100,00')).toMatchObject({ currency: 'EUR', total_amount: null });
  });

  it('a currency that is not known leaves the total open, and so does no currency outside a Dutch document', () => {
    for (const total of ['100,00 kr', '100,00 zł', '¥ 100.00', 'X$ 100.00', '$100.00 CHF', '100.00']) expect(must(`Invoice 3\nTotal   ${total}`), total).toMatchObject({ currency: 'EUR', total_amount: null });
  });

  it('words on a receipt are not currencies', () => {
    for (const line of ['PEN 2 STUKS   1,00', 'TOP 1,00   ALL 2,00', 'GEHOLPEN DOOR RON', 'Huur 20 ft container   100,00', '3 kr   1,00']) {
      expect(must(`Kassabon 12\nBTW NL000099998B57\n${line}\nTotaal   100,00`), line).toMatchObject({ currency: 'EUR', total_amount: '100.00' });
    }
  });

  it('a dollar sign can be another dollar', () => {
    expect(must('Invoice 3\nPrices in CAD\nTotal   $100.00')).toMatchObject({ total_amount: null });
  });
});

describe('dates and numbers', () => {
  it.each([
    ['Factuurdatum: 2 maart 2026', '2026-03-02'],
    ['Factuurdatum   02-03-26', '2026-03-02'],
    ['Invoice date: March 2nd, 2026', '2026-03-02'],
    ['Date of issue\nMar 2, 2026', '2026-03-02'],
    ['Invoice date 2026/03/02', '2026-03-02'],
    ['Factuurdatum 31-02-2026', null],
    // 3 February or 2 March: an English invoice does not say.
    ['Invoice date 03/02/2026', null],
    ['Invoice date 03/22/2026', '2026-03-22'],
    ['Invoice date 03-02-2026', null],
    ['Factuurdatum 03/02/2026', '2026-02-03'],
    ['Vervaldatum 16-03-2026', null],
  ])('%s', (text, date) => expect(must(`Factuurnummer 12-A\nTotal € 10,00\n${text}`.replace(/Factuurnummer/, text.startsWith('Factuur') || text.startsWith('Verval') ? 'Factuurnummer' : 'Invoice number'))).toMatchObject({ invoice_date: date }));

  it('an English invoice of a Dutch supplier has Dutch dates', () => {
    expect(must('Invoice 3\nVAT NL000099998B57\nInvoice date   03-02-2026\nTotal   100.00')).toMatchObject({ invoice_date: '2026-02-03' });
  });

  it('a due date before the invoice date is not a due date', () => {
    expect(must('Factuurdatum 02-03-2026\nVervaldatum 01-03-2026')).toMatchObject({ due_date: null });
  });

  it.each([
    ['Factuurnummer: 2026.0012', '2026.0012'],
    ['Factuurnr. A/12-3', 'A/12-3'],
    ['Invoice number   Date\nINV-77            2026-03-02', 'INV-77'],
    ['Invoice #1234', '1234'],
    ['Factuurnummer   Klantnummer\n                5544', null],
    ['Factuur\n02-03-2026', null],
  ])('%s', (text, number) => expect(must(`${text}\nTotaal 10,00`).invoice_number).toBe(number));

  it('no thousands from a quantity in front of a price, and no percentage as an amount', () => {
    // 3 times 100 or 3100: only VAT that adds up decides.
    expect(must('Factuur 1\nTotaal 3 100,00')).toMatchObject({ total_amount: null });
    expect(must('Factuur F-1\nMontant total   2 400,00 €')).toMatchObject({ total_amount: null });
    expect(must('Factuur 1\nKvK 12345678\nBtw 21%   17,36\nTotaal 3 100,00')).toMatchObject({ total_amount: '100.00' });
    expect(must('Factuur 1\nTotaal 21,00%').total_amount).toBeNull();
  });
});

describe('the supplier', () => {
  it('is never the own company', () => {
    const r = must('Testbedrijf Holding B.V.\nKvK 87654321\nBtw NL000000000B01\nNL20 INGB 0001 2345 67\nFactuur 12\nTotaal 10,00');
    expect(r).toMatchObject({ supplier: { name: null, vat_id: null, kvk_number: null, iban: null, country_code: null }, customer_details_on_document: true });
  });

  it('a receipt without the name or address of the buyer says so (B18)', () => {
    const receipt = 'Bon 7\nTotaal   121,00\nWaarvan 21% btw   21,00';
    const details = (text: string, postalCode: string | null) => readPurchaseText(textLines(items(text)), { ...ME, postalCode }, [])!.customer_details_on_document;
    expect(details(receipt, '1234 ZZ')).toBe(false);
    // Addressed to the person, at the address of the company.
    expect(details(`${receipt}\nA. Voorbeeld\n1234ZZ Utrecht`, '1234 ZZ')).toBe(true);
    // Without an address in the settings there is nothing to compare with.
    expect(details(receipt, null)).toBeNull();
  });

  it('a known contact whose name is on the document', () => {
    expect(must('Bakkerij Jansen\nBon 1\nTotaal 10,00', ['Bakkerij Jansen', 'Slagerij Pietersen']).supplier.name).toBe('Bakkerij Jansen');
    // Part of a word does not count, nor do two contacts.
    expect(must('Bakkerij Jansens\nBon 1\nTotaal 10,00', ['Bakkerij Jansen']).supplier.name).toBeNull();
    expect(must('Bakkerij Jansen\nSlagerij Pietersen\nTotaal 10,00', ['Bakkerij Jansen', 'Slagerij Pietersen']).supplier.name).toBeNull();
  });

  it('two possible suppliers: none', () => {
    expect(must('Een Voorbeeld B.V.\nTwee Voorbeeld B.V.\nKvK 11111111\nKvK 22222222\nTotaal 10,00').supplier).toMatchObject({ name: null, kvk_number: null });
  });
});

describe('text without an invoice in it', () => {
  it.each([['nothing', ''], ['a letter', 'Beste klant,\nBedankt voor je bezoek.'], ['a scanner line', 'Gescand met Voorbeeldscanner']])('%s', (_, text) => expect(read(text)).toBeNull());
});

describe('lines from the items in a pdf', () => {
  const item = (text: string, x: number, y: number, page = 1, height = 10): TextItem => ({ text, x, y, page, height, width: text.length * 5 });

  it('joins pieces of a word, separates words and columns, and follows the page', () => {
    const lines = textLines([item('Tot', 0, 700), item('aal', 15, 700), item('incl.', 33, 701), item('12,10', 200, 699), item('Boven', 0, 780), item('Blad 2', 0, 790, 2)]);
    expect(lines.map((l) => l.cells.map((c) => c.text))).toEqual([['Boven'], ['Totaal incl.', '12,10'], ['Blad 2']]);
  });

  it('makes one hyphen of all kinds, and leaves no control characters', () => {
    expect(textLines([item('F2\u00001 A\u20112\u0007 \u22125,00', 0, 0)])[0]!.text).toBe('F2-1 A-2 -5,00');
  });

  it('leaves empty items out', () => {
    expect(textLines([item(' ', 0, 0), item('', 0, 0)])).toEqual([]);
    expect(textLines([item('Totaal', 0, 0), item('\u0001', 200, 0), item('12,10', 400, 0)])[0]!.text).toBe('Totaal   12,10');
  });

  it('keeps the fixed space in an amount, and makes one space of more', () => {
    expect(textLines([item('Totaal \u00a0\u00a0 1\u00a0234,56', 0, 0)])[0]!.text).toBe('Totaal 1\u00a0234,56');
  });
});

describe('limits', () => {
  it('long runs of spaces do not keep the server busy', () => {
    const items = (text: string, columns: number, rows: number) => Array.from({ length: columns * rows }, (_, i) => ({ page: 1, x: (i % columns) * 500, y: -20 * Math.floor(i / columns), width: 5, height: 10, text }));
    const gap = '\u00a0'.repeat(280);
    const started = performance.now();
    for (const word of ['Totaal', 'Subtotaal', 'Bezorg', 'Factuur', 'Datum']) readPurchaseText(textLines(items(`${word}${gap}x`, 1, 1000)), ME, []);
    // Cells of only control characters are nothing on the page either.
    readPurchaseText(textLines([...items('Totaal', 1, 1), ...items('\u0001', 60, 4000).map((i) => ({ ...i, y: i.y - 20 }))]), ME, []);
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('a pdf full of amounts or labels does not keep the server busy', () => {
    const started = performance.now();
    const many = (line: (i: number) => string) => Array.from({ length: 4000 }, (_, i) => line(i)).join('\n');
    read(many((i) => `Totaal   ${i + 1},${String(i % 100).padStart(2, '0')}   21% btw   ${i},10`));
    read(many(() => `btw ${'1 '.repeat(200)}`));
    read(many(() => 'A'.repeat(400)));
    readPurchaseText(textLines(Array.from({ length: 40_000 }, (_, i) => ({ page: 1, x: i * 200, y: 500, width: 50, height: 10, text: `Totaal ${i},23` }))), ME, []);
    readPurchaseText(textLines(Array.from({ length: 40_000 }, (_, i) => ({ page: 1, x: (i % 30) * 200, y: 100_000 - Math.floor(i / 30) * 12, width: 50, height: 10, text: `Totaal ${i},23` }))), ME, []);
    read('BE' + '1.'.repeat(100_000));
    read('Totaal ' + '1.111'.repeat(40_000));
    read('Voorbeeld '.repeat(20_000) + 'B.V.');
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
