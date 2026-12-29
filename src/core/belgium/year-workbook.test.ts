import { describe, expect, it } from 'vitest';
import { readXlsx } from './xlsx';
import { type Sheet, dayNumber, decimal, workbookParts } from './xlsx-writer';
import { type WorkbookLine, yearSheets } from './year-workbook';

const parts = (sheets: Sheet[]) => new Map(workbookParts(sheets).map((p) => [p.name, p.text]));
const cells = (sheets: Sheet[]) => readXlsx(new Map([...parts(sheets)].filter(([n]) => n.startsWith('xl/worksheets/'))));

describe('writing a workbook', () => {
  it('keeps what looks like a formula as text, and has no formula anywhere', () => {
    const rows = [['Kop'], ['=1+1'], ['+32 9 000'], ['@x'], ['a & <b> "c"\u0001'], ['_x000D_']];
    const files = parts([{ name: 'Blad', widths: [10], rows }]);
    const xml = files.get('xl/worksheets/sheet1.xml')!;
    expect(xml).toContain('t="inlineStr" s="0"><is><t xml:space="preserve">=1+1</t>');
    expect(xml).not.toMatch(/<f[ >/]/);
    expect(cells([{ name: 'Blad', widths: [10], rows }])[0]!.map((r) => r[0])).toEqual(['Kop', '=1+1', '+32 9 000', '@x', 'a & <b> "c" ', '_x005F_x000D_']);
  });

  it('writes amounts exactly and dates as Excel counts them', () => {
    expect([0, 5, -5, 123_456, -100, 9_007_199_254_740_991].map(decimal)).toEqual(['0.00', '0.05', '-0.05', '1234.56', '-1.00', '90071992547409.91']);
    expect(() => decimal(1.5)).toThrow();
    expect(dayNumber('1900-03-01')).toBe(61);
    expect(dayNumber('2026-12-31')).toBe(46_387);
  });

  it('names columns past Z and refuses a sheet name Excel does not take', () => {
    expect(parts([{ name: 'Breed', widths: [], rows: [Array.from({ length: 28 }, () => 'x')] }]).get('xl/worksheets/sheet1.xml')).toContain('r="AB1"');
    expect(() => workbookParts([{ name: 'a/b', widths: [], rows: [] }])).toThrow('Invalid sheet name');
  });
});

describe('the books of a year in a workbook (BE82)', () => {
  const line = (entryNo: number, date: string, accountId: string, amountCents: number, more: Partial<WorkbookLine> = {}): WorkbookLine => ({ entryNo, date, source: 'Memoriaal', entryDescription: `Boeking ${entryNo}`, accountId, description: null, amountCents, vatCode: null, vatRubric: null, vatComponent: null, contactId: null, documentNumber: null, ...more });
  const sheets = yearSheets({
    year: 2026,
    accounts: [{ id: 'd', code: '400000', name: 'Handelsdebiteuren', systemRole: 'debtors' }, { id: 'o', code: '700000', name: 'Omzet', systemRole: null }, { id: 'b', code: '550000', name: 'Bank', systemRole: null }, { id: 'z', code: '999999', name: 'Ongebruikt', systemRole: null }],
    contacts: [{ id: 'k', name: '=Klant', address: 'Straat 1, Gent', country: 'BE', vatId: null, enterpriseNumber: null }],
    lines: [
      line(1, '2025-06-01', 'd', 12_100, { contactId: 'k' }), line(1, '2025-06-01', 'o', -12_100),
      line(2, '2026-02-01', 'b', 12_100), line(2, '2026-02-01', 'd', -12_100, { contactId: 'k' }),
      line(3, '2026-03-01', 'd', 305, { vatRubric: '87', vatComponent: 'base' }), line(3, '2026-03-01', 'o', -305),
      line(4, '2027-01-01', 'b', 999), line(4, '2027-01-01', 'o', -999),
    ],
  });
  const read = Object.fromEntries(sheets.map((s, i) => [s.name, cells(sheets)[i]!]));

  it('has a trial balance that adds up, without the next year', () => {
    expect(read.Kolommenbalans!.slice(1)).toEqual([
      ['400000', 'Handelsdebiteuren', '121.00', '3.05', '121.00', '3.05'],
      ['550000', 'Bank', '0.00', '121.00', '0.00', '121.00'],
      ['700000', 'Omzet', '-121.00', '0.00', '3.05', '-124.05'],
      ['', 'Totaal', '0.00', '124.05', '124.05', '0.00'],
    ]);
  });

  it('starts each ledger account at its opening balance and ends at the balance of the trial balance', () => {
    expect(read.Grootboek!.filter((r) => r[0] === '400000').map((r) => r[9])).toEqual(['121.00', '0.00', '3.05']);
    expect(read.Journaal).toHaveLength(5);
    // An own code of the app for a purchase becomes the grids of the return.
    expect(read.Journaal![3]![10]).toBe('82, 87');
  });

  it('shows customers with their balance, and what has no contact', () => {
    expect(read.Klanten!.slice(1)).toEqual([
      ['=Klant', 'Straat 1, Gent', 'BE', '', '', '121.00', '0.00'],
      ['Zonder relatie', '', '', '', '', '0.00', '3.05'],
      ['Totaal', '', '', '', '', '121.00', '3.05'],
    ]);
    expect(read.Leveranciers!.slice(1)).toEqual([['Totaal', '', '', '', '', '0.00', '0.00']]);
  });
});
