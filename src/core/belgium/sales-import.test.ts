import { describe, expect, it } from 'vitest';
import { ublBytes } from '../../../tests/helpers/ubl';
import { vatCodeMap } from '../vat';
import {
  type ImportedVatLine,
  type TableRow,
  guessSeparator,
  importedSalesEntry,
  inTheBooks,
  missingColumns,
  pdfForInvoice,
  saleFromUbl,
  salesFromTable,
  salesVatCode,
  seriesValue,
  suggestMapping,
  tableAmount,
  tableDate,
} from './sales-import';
import { BELGIAN_VAT_CODES } from './seed-data';
import { parseUbl } from './ubl';

const rows = (...cells: string[][]): TableRow[] => cells.map((c, i) => ({ line: i + 2, cells: c }));
const HEADER = ['Factuurnummer', 'Factuurdatum', 'Klant', 'Btw-nummer', 'Bedrag excl. btw', 'Btw', 'Totaal incl. btw', 'Openstaand'];
const mapping = suggestMapping(HEADER);
const one = (...cells: string[]) => salesFromTable(rows(cells), mapping)[0]!;

it('refuses an invoice that is in the table twice, instead of doubling it', () => {
  const row = ['F-1', '2024-03-01', 'Klant', '', '100,00', '21,00', '121,00', ''];
  expect(salesFromTable(rows(row, row), mapping)).toEqual([expect.objectContaining({ number: 'F-1', invoice: null, error: expect.stringContaining('twee keer') })]);
  // Two equal lines of one invoice, with its total on both.
  const line = [...row.slice(0, 6), '242,00', ''];
  expect(salesFromTable(rows(line, line), mapping)[0]!.invoice).toMatchObject({ subtotalCents: 20000, totalCents: 24200 });
});

describe('columns of a table', () => {
  it('recognises Dutch, French and English titles', () => {
    expect(mapping).toEqual({ number: 0, invoiceDate: 1, customer: 2, vatId: 3, base: 4, vat: 5, total: 6, open: 7 });
    expect(suggestMapping(['Numéro', 'Date facture', 'Client', 'HTVA', 'TVA', 'TVAC'])).toEqual({ number: 0, invoiceDate: 1, customer: 2, base: 3, vat: 4, total: 5 });
    expect(suggestMapping(['Invoice number', 'Date', 'Customer', 'Amount', 'VAT %'])).toEqual({ number: 0, invoiceDate: 1, customer: 2, total: 3, rate: 4 });
  });
  it('says what is missing', () => {
    expect(missingColumns(mapping)).toEqual([]);
    expect(missingColumns({ number: 0, total: 1 })).toEqual(['Factuurdatum', 'Naam van de klant', 'twee van de drie bedragen (zonder btw, btw, totaal met btw)']);
  });
  it('guesses the separator from the titles', () => {
    expect(guessSeparator('a;b;c\n1,2,3,4')).toBe(';');
    expect(guessSeparator('a,b\n')).toBe(',');
    expect(guessSeparator('"a;b;c"\td\te\n')).toBe('\t');
  });
});

describe('amounts and dates', () => {
  it.each([
    ['1.234,56', 123456],
    ['1,234.56', 123456],
    ['1.234.567,8', 123456780],
    ['€ 12,5', 1250],
    ['1 234,00', 123400],
    ['-40,10', -4010],
    ['40,10-', -4010],
    ['(40.10)', -4010],
    ['100', 10000],
    ['0', 0],
  ])('reads %s', (raw, cents) => expect(tableAmount(raw, 'Bedrag')).toBe(cents));
  it.each(['1.234', '1,234', '12,345', 'n.v.t.', '1.234,567', '1,234,56', ''])('refuses %s', (raw) => expect(() => tableAmount(raw, 'Bedrag')).toThrow(/Bedrag/));
  it('reads a sum in Excel that is a hair off', () => {
    expect(tableAmount('100.10000000000001', 'Bedrag', true)).toBe(10010);
    expect(tableAmount('100.09999999999999', 'Bedrag', true)).toBe(10010);
    expect(tableAmount('0.99999999', 'Bedrag', true)).toBe(100);
    expect(() => tableAmount('100.105', 'Bedrag', true)).toThrow('meer dan twee decimalen');
  });
  it('reads dates, also the day number of Excel', () => {
    expect(tableDate('5/3/2025', 'Datum')).toBe('2025-03-05');
    expect(tableDate('2025-03-05 00:00:00', 'Datum')).toBe('2025-03-05');
    expect(tableDate('45721', 'Datum', true)).toBe('2025-03-05');
    expect(() => tableDate('45721', 'Datum')).toThrow();
    expect(() => tableDate('31/02/2025', 'Datum')).toThrow();
  });
});

describe('invoices in a table', () => {
  it('reads an invoice and derives the rate', () => {
    const r = one('2024-001', '15/03/2024', 'Bakkerij Voorbeeld', '0876.543.270', '1.000,00', '210,00', '1.210,00', '210,00');
    expect(r).toMatchObject({ source: 'Rij 2', number: '2024-001', error: null });
    expect(r.invoice).toMatchObject({
      kind: 'invoice',
      invoiceDate: '2024-03-15',
      customer: { name: 'Bakkerij Voorbeeld', vatId: 'BE0876543270', enterpriseNumber: '0876543270', countryCode: 'BE' },
      vatLines: [{ category: null, rateBps: 2100, baseCents: 100000, vatCents: 21000 }],
      totalCents: 121000,
      openCents: 21000,
    });
  });
  it('joins the rows of one invoice, with a repeated total or a total per row', () => {
    for (const totals of [['227,00', '227,00'], ['121,00', '106,00']]) {
      const [r] = salesFromTable(rows(['7', '15/03/2024', 'Klant', '', '100,00', '21,00', totals[0]!, ''], ['7', '15/03/2024', 'Klant', '', '100,00', '6,00', totals[1]!, '']), mapping);
      expect(r).toMatchObject({ source: 'Rijen 2, 3', invoice: { totalCents: 22700, vatCents: 2700, vatLines: [{ rateBps: 2100 }, { rateBps: 600 }] } });
    }
  });
  it('turns negative amounts into a credit note', () => {
    expect(one('C1', '15/03/2024', 'Klant', '', '-100,00', '-21,00', '-121,00', '-121,00').invoice).toMatchObject({ kind: 'credit_note', totalCents: 12100, vatCents: 2100, openCents: 12100 });
  });
  it('never corrects what does not add up', () => {
    expect(one('1', '15/03/2024', 'Klant', '', '100,00', '21,00', '121,01', '').error).toContain('niet het totaal');
    expect(one('1', '15/03/2024', 'Klant', '', '100,00', '', '', '').error).toContain('ontbreken bedragen');
    expect(one('1', '15/03/2024', 'Klant', '', '100,00', '21,00', '121,00', '130,00').error).toContain('openstaande');
    expect(one('1', '15/03/2024', '', '', '100,00', '21,00', '121,00', '').error).toContain('klant');
  });
  it('names every row, also one without a number', () => {
    const r = salesFromTable(rows(['', '', 'Totaal', '', '100,00', '21,00', '121,00', ''], ['', '', '', '', '', '', '', '']), mapping);
    expect(r).toEqual([{ source: 'Rij 2', number: null, invoice: null, error: 'Het factuurnummer ontbreekt.', notes: [] }]);
  });
  it('refuses two different invoices with one number', () => {
    const r = salesFromTable(rows(['1', '15/03/2024', 'A', '', '100', '21', '121', ''], ['1', '15/03/2024', 'B', '', '100', '21', '121', '']), mapping);
    expect(r[0]!.error).toContain('niet dezelfde klant');
  });
  it('keeps VAT without a clear rate, for an invoice that is only stored', () => {
    expect(one('1', '15/03/2024', 'Klant', '', '200,00', '27,00', '227,00', '').invoice!.vatLines[0]!.rateBps).toBeNull();
  });
  it('leaves out an invalid VAT number and says so', () => {
    const r = one('1', '15/03/2024', 'Klant', 'BE0123456789', '100', '21', '121', '');
    expect(r.invoice!.customer.vatId).toBeNull();
    expect(r.notes[0]).toContain('BE0123456789');
  });
});

describe('e-invoices', () => {
  it('reads the customer and the credited invoice', () => {
    const extra = '<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>V-9</cbc:ID></cac:InvoiceDocumentReference></cac:BillingReference>';
    const r = saleFromUbl('c.xml', parseUbl(ublBytes({ creditNote: true, id: 'C-1', extra, buyer: { name: 'Klant BV', vatId: 'BE0876543270' } })));
    expect(r.invoice).toMatchObject({ kind: 'credit_note', number: 'C-1', creditedNumber: 'V-9', customer: { name: 'Klant BV', enterpriseNumber: '0876543270', city: 'Gent', addressLine1: 'Voorbeeldstraat 1' }, totalCents: 12100 });
  });
  it('refuses another currency', () => {
    expect(saleFromUbl('x.xml', parseUbl(ublBytes({ currency: 'USD' }))).error).toContain('USD');
  });
});

describe('what the books hold already', () => {
  const books = { start: '2026-01-01', imported: [{ start: '2026-01-01', end: '2026-03-31' }], isClosed: () => false };
  it('follows the start date and the imported years', () => {
    expect(inTheBooks('2025-12-31', books)).toBe(true);
    expect(inTheBooks('2026-03-31', books)).toBe(true);
    expect(inTheBooks('2026-04-01', books)).toBe(false);
  });
});

describe('VAT codes', () => {
  const line = (o: Partial<ImportedVatLine>): ImportedVatLine => ({ category: null, rateBps: 0, baseCents: 10000, vatCents: 0, ...o });
  const be = { vatId: 'BE0876543270', countryCode: 'BE' };
  const nl = { vatId: 'NL123456789B01', countryCode: 'NL' };
  it.each([
    [line({ rateBps: 2100, vatCents: 2100 }), be, 'V21'],
    [line({ rateBps: 600, vatCents: 603 }), be, 'V6'],
    [line({ category: 'AE' }), be, 'VVERL'],
    [line({ category: 'AE' }), nl, 'VEUD'],
    [line({ category: 'K' }), nl, 'VEUG'],
    [line({ category: 'G' }), { vatId: null, countryCode: 'US' }, 'VEXP'],
    [line({ category: 'E' }), be, 'VVRIJ'],
    [line({}), be, 'VGEEN'],
  ])('%o', (l, customer, code) => expect(salesVatCode(l, customer, 'VGEEN').code).toBe(code));
  it.each([line({ rateBps: 1900, vatCents: 1900 }), line({ rateBps: 2100, vatCents: 2106 }), line({ rateBps: null, vatCents: 1300 }), line({ category: 'K' }), line({ vatCents: 1 })])('refuses %o', (l) => {
    expect(salesVatCode(l, be, null).error).toBeTruthy();
  });
  it('asks why there is no VAT', () => expect(salesVatCode(line({}), be, null).error).toContain('Kies'));
  it('only names codes that exist', () => {
    const codes = new Set(BELGIAN_VAT_CODES.map((c) => c.code));
    for (const c of ['V21', 'V12', 'V6', 'V0', 'VVERL', 'VEUD', 'VEUG', 'VEXP', 'VVRIJ', 'VGEEN']) expect(codes).toContain(c);
  });
});

describe('the journal entry', () => {
  const codes = vatCodeMap(BELGIAN_VAT_CODES);
  const accounts = { debtors: 'deb', vatPayable: 'vat' };
  const lines = [{ accountId: 'rev', vatCode: 'V21', baseCents: 10000, vatCents: 2101 }];
  it('books the VAT that is on the invoice', () => {
    const entry = importedSalesEntry({ kind: 'invoice', lines, codes, accounts, originalOpenCents: 0 });
    expect(entry.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null])).toEqual([['deb', 12101, null], ['rev', -10000, '03'], ['vat', -2101, '54']]);
  });
  it('lowers the open amount of the credited invoice first', () => {
    const entry = importedSalesEntry({ kind: 'credit_note', lines, codes, accounts, originalOpenCents: 5000 });
    expect(entry.filter((l) => l.accountId === 'deb').map((l) => [l.amountCents, l.openItem])).toEqual([[-5000, 'original'], [-7101, 'self']]);
    expect(entry.reduce((n, l) => n + l.amountCents, 0)).toBe(0);
  });
});

describe('numbers and files', () => {
  it('finds the counter of a number in the own series', () => {
    expect(seriesValue('{jjjj}-{nnnn}', '2025-02-01', '2025-0012')).toBe(12);
    expect(seriesValue('{jjjj}-{nnnn}', '2025-02-01', '2024-0012')).toBeNull();
    expect(seriesValue('F.{jj}/{nnn}', '2025-02-01', 'F.25/1234')).toBe(1234);
    expect(seriesValue('{nnnn}', '2025-02-01', 'A0012')).toBeNull();
  });
  it('pairs a PDF by its name', () => {
    const files = ['Factuur 2024-001 Bakkerij.pdf', '2024-0010.pdf', '17.pdf', 'V_2024_5.pdf'];
    expect(pdfForInvoice('2024-001', files)).toBe(files[0]);
    expect(pdfForInvoice('2024-0010', files)).toBe(files[1]);
    expect(pdfForInvoice('17', files)).toBe(files[2]);
    expect(pdfForInvoice('V/2024/5', files)).toBe(files[3]);
    expect(pdfForInvoice('5', files)).toBeNull();
    expect(pdfForInvoice('2024-001', [...files, 'kopie 2024-001.pdf'])).toBeNull();
  });
});
