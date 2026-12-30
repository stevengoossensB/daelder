import { describe, expect, it } from 'vitest';
import { findEnterpriseNumbers } from './belgium/identifiers';
import { layoutLines, linesOfText } from './document-layout';
import { type ReaderContext, amountsIn, datesIn, localReadingMessage, readDocument, storedLocalSchema, vatForTotal } from './document-reader';

// BE47: reading a document without AI. All companies, numbers and invoices here are invented.

const BE: ReaderContext = { country: 'BE', own: { names: ['Frugal Test', 'Frugal Test BV'], vatId: 'BE0999999922', number: '0999999922', iban: null, postalCode: '3000' }, contacts: [] };
const NL: ReaderContext = { country: 'NL', own: { names: ['Frugal Test'], vatId: 'NL000099998B57', number: '12345678', iban: null, postalCode: '1234 AB' }, contacts: [] };
const read = (text: string, ctx = BE) => {
  const r = readDocument(linesOfText(text), 'text', ctx);
  expect(storedLocalSchema.parse(r)).toEqual(r);
  return r;
};

const BELGIAN = `
Drukkerij Voorbeeld BV                       FACTUUR
Marktplein 2, 9000 Gent
BTW BE 0876.543.270                          Frugal Test BV
IBAN BE68 5390 0754 7034                     Kanaalweg 1, 3000 Leuven
                                             BTW BE 0999.999.922
Factuurnummer      Factuurdatum      Vervaldatum
2026-0117          03/12/2026        02/01/2027

Omschrijving                Aantal     Prijs      Btw     Bedrag
Visitekaartjes              2          500,00     21 %    1.000,00
Folders                     1          234,50     21 %    234,50

Totaal excl. btw                                          1.234,50
Btw 21 %                                                  259,25
Totaal incl. btw                                          € 1.493,75
Creditnota's enkel na akkoord.
`;

describe('a Belgian invoice', () => {
  it('gives every field, and is certain when the amounts add up', () => {
    expect(read(BELGIAN)).toEqual({
      source: 'local', method: 'text', documentType: 'invoice',
      supplier: { name: 'Drukkerij Voorbeeld BV', vatId: 'BE0876543270', kvkNumber: null, enterpriseNumber: '0876543270', countryCode: 'BE', iban: 'BE68539007547034' },
      invoiceNumber: '2026-0117', invoiceDate: '2026-12-03', deliveryDate: null, dueDate: '2027-01-02', currency: 'EUR',
      totalCents: 149375, amountDueCents: null, vatLines: [{ rateBps: 2100, baseCents: 123450, vatCents: 25925 }], vatTreatment: 'charged',
      customerDetails: true, missing: [], certain: true, aiError: null, paymentReference: null,
    });
  });

  it('keeps the structured communication to pay with, when there is one', () => {
    expect(read(`${BELGIAN}\nMededeling +++010/8068/17183+++`).paymentReference).toBe('010806817183');
    // A wrong one, loose digits and two different ones are none.
    for (const text of ['+++010/8068/17184+++', 'Tel. 010 8068 17183', '+++010/8068/17183+++ of +++000/0000/00101+++']) expect(read(`${BELGIAN}\n${text}`).paymentReference).toBeNull();
  });

  it('is not certain when an amount is misread, and names what is missing', () => {
    const r = read(BELGIAN.replace('259,25', '269,25').replace('2026-0117', ''));
    expect(r).toMatchObject({ totalCents: 149375, vatLines: [], invoiceNumber: null, certain: false, missing: ['invoice_number', 'vat'] });
    expect(localReadingMessage(r)).toBe('Niet gevonden op het stuk: het factuurnummer en de btw. Vul dit zelf in.');
  });

  it('never takes the buyer for the supplier', () => {
    const r = read(BELGIAN.replace('BTW BE 0876.543.270', '').replace('Drukkerij Voorbeeld BV', ''));
    expect(r.supplier).toMatchObject({ name: null, vatId: null, enterpriseNumber: null });
    expect(r.certain).toBe(false);
  });

  it('two possible suppliers are none', () => {
    expect(read(`${BELGIAN}\nBTW BE 0123.456.749`)).toMatchObject({ supplier: { vatId: null }, certain: false });
  });

  it('reads several rates, and a line without VAT', () => {
    const r = read(`Bakkerij Proef NV\nBTW BE0876543270\nFactuur nr. F-88\nDatum: 5 december 2026\nBtw 6 %   100,00   6,00\nBtw 21 %   50,00   10,50\n0 %   20,00   0,00\nTe betalen   186,50 EUR`);
    expect(r).toMatchObject({ invoiceNumber: 'F-88', invoiceDate: '2026-12-05', totalCents: 18650, certain: true });
    expect(r.vatLines).toEqual([{ rateBps: 2100, baseCents: 5000, vatCents: 1050 }, { rateBps: 600, baseCents: 10000, vatCents: 600 }, { rateBps: 0, baseCents: 2000, vatCents: 0 }]);
  });

  it('reads French', () => {
    expect(read(`Imprimerie Exemple SRL\nTVA BE 0876.543.270\nFacture n° 2026/45\nDate de facture : 1er décembre 2026\nDate d'échéance : 31/12/2026\nTotal HTVA   200,00 €\nTVA 21%   42,00 €\nTotal TVAC   242,00 €`)).toMatchObject({
      supplier: { name: 'Imprimerie Exemple SRL' }, invoiceNumber: '2026/45', invoiceDate: '2026-12-01', dueDate: '2026-12-31', totalCents: 24200, certain: true,
    });
  });

  it('a credit note has a title that says so', () => {
    expect(read(BELGIAN.replace('FACTUUR', 'CREDITNOTA').replace('€ 1.493,75', '-1.493,75').replace('259,25', '-259,25').replace(/1\.234,50$/m, '-1.234,50'))).toMatchObject({ documentType: 'credit_note', totalCents: 149375, vatLines: [{ baseCents: 123450, vatCents: 25925 }] });
  });

  it('reverse charge has no VAT, and asks about goods or services from abroad', () => {
    expect(read('Bouw Voorbeeld BV\nBTW BE0876543270\nFactuur 12-A\nFactuurdatum 01/12/2026\nTotaal   500,00\nBtw verlegd')).toMatchObject({ vatTreatment: 'reverse_charge', totalCents: 50000, missing: [], certain: false });
    expect(read('Beispiel GmbH\nUSt-IdNr. DE123456789\nRechnung Nr. R-7\nRechnungsdatum 01.12.2026\nGesamtbetrag   500,00\nReverse charge')).toMatchObject({ supplier: { countryCode: 'DE' }, invoiceNumber: 'R-7', vatTreatment: 'reverse_charge', missing: ['supply_type'] });
  });

  it('foreign VAT is not Belgian VAT', () => {
    expect(read('Winkel Voorbeeld B.V.\nBtw NL000099998B57\nFactuurnummer 9\nFactuurdatum 01-12-2026\nSubtotaal 100,00\n21% btw 21,00\nTotaal 121,00')).toMatchObject({ vatTreatment: 'foreign_vat', certain: false });
  });
});

describe('the total of a document with totals per line', () => {
  const head = 'Drukkerij Voorbeeld BV\nBTW BE 0876.543.270\nFactuur nr. F-12\nFactuurdatum: 05/12/2026\n';
  const items = (header: string) => `${head}\nArtikel        Excl       Btw       ${header}\nHosting        100,00     21,00     121,00\nDomein         10,00      2,10      12,10\n`;

  it('the header of a column is not the label of the total', () => {
    for (const header of ['Totaal incl. btw', 'Totaal', 'Total TVAC']) {
      for (const end of ['Totaal', 'Totaal incl. btw', 'Te betalen']) {
        const r = read(`${items(header)}\nSubtotaal      110,00\nBtw 21 %       23,10\n${end}         133,10`);
        expect(r, `${header} / ${end}`).toMatchObject({ totalCents: 13310, vatLines: [{ rateBps: 2100, baseCents: 11000, vatCents: 2310 }] });
      }
    }
  });

  it('a part of a larger total stays open, and is never certain', () => {
    const end = (label: string) => `\nNetto          110,00\nBtw 21 %       23,10\n${label}     133,10`;
    const group = `${head}Hosting   100,00   21,00\nTotaal hosting   121,00\n`;
    const texts = [
      ...['Eindbedrag', 'Saldo'].map((l) => items('Totaal incl. btw') + end(l)),
      `${group}Domein   10,00   2,10\nTotaal domein   12,10\nSubtotaal   110,00\nBtw 21 %   23,10\nTotaal   133,10`,
      `${group}Domein   10,00   2,10   12,10\n\nExcl. btw   Btw 21 %   Totaal incl. btw\n110,00      23,10      133,10`,
    ];
    for (const text of texts) {
      const r = read(text);
      expect(r, text).toMatchObject({ totalCents: null, vatLines: [], certain: false });
      expect(r.missing).toContain('total');
    }
  });

  it('one line under the header, with or without a total below it', () => {
    for (const end of ['', '\n\nSubtotaal   100,00\nBtw 21 %     21,00\nTotaal      121,00']) {
      const r = read(`${head}\nArtikel      Excl       Btw 21 %   Totaal incl. btw\nHosting      100,00     21,00      121,00${end}`);
      expect(r, end).toMatchObject({ totalCents: 12100, vatLines: [{ baseCents: 10000, vatCents: 2100 }] });
    }
  });
});

describe('a Dutch document', () => {
  it('uses the KVK number and Dutch VAT', () => {
    expect(read('Kantoorshop Proef B.V.\nKvK 87654321\nFactuurnummer: INV 2026-9\nFactuurdatum: 01-12-2026\nSubtotaal   100,00\nBtw 9%   9,00\nTotaal incl. btw   109,00', NL)).toMatchObject({
      supplier: { kvkNumber: '87654321', countryCode: 'NL', enterpriseNumber: null }, invoiceNumber: 'INV 2026-9', totalCents: 10900, vatLines: [{ rateBps: 900 }], certain: true,
    });
  });

  it('a known supplier is recognised on a receipt by name', () => {
    const r = read('PROEFMARKT\n01-12-2026 12:30\nMelk   1,00\nBtw 9%   0,92   0,08\nTotaal   1,00', { ...NL, contacts: [{ companyName: 'Proefmarkt B.V.' }] });
    expect(r).toMatchObject({ documentType: 'receipt', supplier: { name: 'Proefmarkt B.V.' }, invoiceDate: '2026-12-01', totalCents: 100, missing: ['supplier_number'] });
  });

  it('text without an invoice gives nothing', () => {
    expect(read('Beste klant,\nbedankt voor je bezoek.')).toMatchObject({ totalCents: null, invoiceDate: null, certain: false });
  });
});

describe('the parts', () => {
  it('a file made to be slow is still read quickly', () => {
    const start = performance.now();
    read(`${'a '.repeat(200_000)}\n${'1'.repeat(200_000)}\n${'Totaal 1,00  '.repeat(20_000)}\n${Array.from({ length: 3000 }, (_, i) => `21% 6% 12% ${i},00 ${i * 2},10`).join('\n')}`);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('amounts in Belgian and English notation, never a percentage or a date', () => {
    const c = (s: string) => amountsIn(s).map((a) => (a.negative ? -a.cents : a.cents));
    expect(c('1.234,56 € 1,234.56 $1234.56 12,00-')).toEqual([123456, 123456, 123456, -1200]);
    expect(c('21,00 % 01.12.2026 BE0876.543.270 12,345')).toEqual([]);
    expect(c('2 100,00')).toEqual([210000, 10000]);
    expect(c('-5,25 - 3,00')).toEqual([-525, -300]);
  });

  it('dates: day first, and impossible dates are none', () => {
    expect(datesIn('3/12/2026, 2026-12-04, 5 mei 2026, December 6, 2026, 7.12.26')).toEqual(['2026-12-03', '2026-12-04', '2026-05-05', '2026-12-06', '2026-12-07']);
    expect(datesIn('31/02/2026 12 stuks 2026')).toEqual([]);
  });

  it('two explanations of a total are none', () => {
    expect(vatForTotal(linesOfText('6 %  21 %\n100,00  6,00  106,00\n87,60  18,40'), 10600, 'BE')).toBeNull();
  });

  it('enterprise numbers need a mark, because ten digits can be a phone number', () => {
    expect(findEnterpriseNumbers('BE 0876.543.270 RPR Gent 0123 456 749')).toEqual(['0876543270', '0123456749']);
    expect(findEnterpriseNumbers('tel 0876543270 en BE0876543271')).toEqual([]);
  });

  it('words become lines and columns by their place', () => {
    const w = (text: string, x0: number, y: number) => ({ text, x0, x1: x0 + text.length * 5, y, height: 10 });
    expect(layoutLines([w('121,00', 300, 51), w('Totaal', 10, 50), w('btw', 43, 50.5), w('Onder', 10, 70)]).map((l) => l.map((s) => s.text))).toEqual([['Totaal btw', '121,00'], ['Onder']]);
  });
});
