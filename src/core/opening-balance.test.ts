import { describe, expect, it } from 'vitest';
import { assertValidJournalLines } from './journal';
import { type OpeningAccount, type OpeningItem, buildOpeningLines, checkOpening, continueNumbering, openVatCents, openingAccountRefusal, positionInNumbering } from './opening-balance';
import { STANDARD_CHART } from './seed-data';

const chart: OpeningAccount[] = STANDARD_CHART.map((a) => ({ id: a.code, code: a.code, name: a.name, type: a.type, systemRole: a.systemRole, closesAtYearEnd: a.closesAtYearEnd }));
const words = { withVat: true, equityName: '0500 Eigen vermogen' };
const refusal = (code: string, withVat = true) => openingAccountRefusal(chart.find((a) => a.code === code)!, { ...words, withVat });
const item = (side: OpeningItem['side'], ref: string, openCents: number, totalCents = openCents): OpeningItem => ({ side, ref, openCents, totalCents, description: ref });

describe('openingAccountRefusal', () => {
  it('allows the balance sheet and refuses what belongs to a year', () => {
    for (const code of ['0100', '0110', '0500', '1000', '1090', '1100', '1190', '1550', '1600', '1690', '1990']) expect(refusal(code), code).toBeNull();
    for (const code of ['4200', '8000', '0510', '0520', '0530']) expect(refusal(code), code).toMatch(/0500 Eigen vermogen/);
  });

  it('keeps VAT of before the start out of the first return (B38)', () => {
    for (const code of ['1400', '1500']) expect(refusal(code), code).toMatch(/Btw-afdracht/);
    for (const code of ['1400', '1500', '1550']) expect(refusal(code, false), code).toMatch(/geen btw-aangifte/);
  });
});

describe('checkOpening', () => {
  const balances = [{ accountId: '1000', amountCents: 500000 }, { accountId: '1100', amountCents: 121000 }, { accountId: '1600', amountCents: -60500 }, { accountId: '0500', amountCents: -560500 }];

  it('compares the documents with the balances of debtors and creditors', () => {
    const c = checkOpening(balances, chart, [item('debtors', 's1', 100000, 121000), item('creditors', 'p1', 60500)]);
    expect(c).toEqual({
      debitCents: 621000, creditCents: 621000, differenceCents: 0,
      debtors: { balanceCents: 121000, documentsCents: 100000, restCents: 21000 },
      creditors: { balanceCents: -60500, documentsCents: -60500, restCents: 0 },
    });
  });

  it('shows by how much the balance is off', () => {
    expect(checkOpening(balances.slice(0, 3), chart, []).differenceCents).toBe(560500);
  });
});

describe('buildOpeningLines', () => {
  const build = (balances: [string, number][], items: OpeningItem[]) => buildOpeningLines(balances.map(([accountId, amountCents]) => ({ accountId, amountCents })), chart, items).map((l) => [l.accountId, l.amountCents, l.ref]);

  it('splits debtors and creditors into the documents and what has none (B53)', () => {
    const lines = build([['1000', 500000], ['1100', 121000], ['1600', -60500], ['0500', -560500]], [item('debtors', 's1', 100000, 121000), item('creditors', 'p1', 40000), item('creditors', 'p2', 25500)]);
    expect(lines).toEqual([
      ['0500', -560500, null],
      ['1000', 500000, null],
      ['1100', 100000, 's1'],
      ['1100', 21000, null],
      ['1600', -40000, 'p1'],
      ['1600', -25500, 'p2'],
      // 5,000 more in documents than the balance says: the rest is on the other side.
      ['1600', 5000, null],
    ]);
    expect(() => assertValidJournalLines(lines.map(([accountId, amountCents]) => ({ accountId: String(accountId), amountCents: Number(amountCents) })))).not.toThrow();
  });

  it('books documents on an account without a balance of its own', () => {
    expect(build([['1000', 100], ['0500', -100]], [item('debtors', 's1', 50)])).toEqual([['0500', -100, null], ['1000', 100, null], ['1100', 50, 's1'], ['1100', -50, null]]);
  });

  it('refuses what cannot be booked', () => {
    expect(() => build([['1000', 100]], [])).toThrow(/evenwicht/);
    expect(() => build([['1000', 100], ['1000', -100]], [])).toThrow(/twee keer/);
    expect(() => build([['1000', 0], ['0500', 0]], [])).toThrow(/leeg/);
    expect(() => build([['1100', 100], ['0500', -100]], [item('debtors', 's1', 0, 100)])).toThrow(/openstaande bedrag/);
    expect(() => build([['1100', 200], ['0500', -200]], [item('debtors', 's1', 200, 100)])).toThrow(/openstaande bedrag/);
  });
});

describe('openVatCents', () => {
  it('is the VAT in the part that is still open, in whole cents', () => {
    expect(openVatCents({ vatCents: 21000, totalCents: 121000, openCents: 121000 })).toBe(21000);
    // 210 x 400 / 1210 = 69,4214...
    expect(openVatCents({ vatCents: 21000, totalCents: 121000, openCents: 40000 })).toBe(6942);
    expect(openVatCents({ vatCents: 0, totalCents: 50000, openCents: 20000 })).toBe(0);
  });
});

describe('continueNumbering', () => {
  const next = (...numbers: [string, string][]) => continueNumbering(numbers.map(([number, date]) => ({ number, date })), '2026-01-01');
  it('derives the format from the last invoice', () => {
    expect(next(['F2025-0009', '2025-11-01'], ['F2025-0042', '2025-12-10'])).toEqual({ last: 'F2025-0042', format: 'F{jjjj}-{nnnn}', nextValue: 1, nextNumber: 'F2026-0001' });
    expect(next(['0119', '2025-12-10'], ['0120', '2025-12-10'])).toEqual({ last: '0120', format: '{nnnn}', nextValue: 121, nextNumber: '0121' });
    expect(next(['20250042', '2025-12-10'])).toEqual({ last: '20250042', format: '{jjjj}{nnnn}', nextValue: 1, nextNumber: '20260001' });
    expect(next(['F999', '2025-12-10'])).toEqual({ last: 'F999', format: 'F{nnnn}', nextValue: 1000, nextNumber: 'F1000' });
  });

  it('only names the last number when no format fits', () => {
    expect(next(['INV 12', '2025-12-10'])).toEqual({ last: 'INV 12', format: null, nextValue: null, nextNumber: null });
    expect(next()).toBeNull();
  });
});

describe('positionInNumbering', () => {
  it('knows no number for a format that gives none, whatever is in it', () => {
    const started = performance.now();
    for (const format of ['(a+)+{nnnn}', '.*{nnnn}', 'F|{nnnn}', '{nnnn}{nnnn}', 'geen teller']) expect(positionInNumbering(format, `${'a'.repeat(60)}!`, 2026), format).toBeNull();
    expect(performance.now() - started).toBeLessThan(200);
  });

  const at = (format: string, number: string) => positionInNumbering(format, number, 2026);
  it('finds the numbers that our own numbering would give once more', () => {
    expect(at('{nnnn}', '0120')).toEqual({ seriesKey: 'all', value: 120 });
    expect(at('{nnnn}', '10120')).toEqual({ seriesKey: 'all', value: 10120 });
    expect(at('F{jjjj}-{nnnn}', 'F2025-0042')).toEqual({ seriesKey: '2025', value: 42 });
    expect(at('{jjjj}{nnnn}', '20260007')).toEqual({ seriesKey: '2026', value: 7 });
    expect(at('{jj}.{nnn}', '26.007')).toEqual({ seriesKey: '2026', value: 7 });
    expect(at('{nnn}/{jj}/{jjjj}', '007/26/2026')).toEqual({ seriesKey: '2026', value: 7 });
  });

  it('ignores every other number', () => {
    for (const [format, number] of [
      ['{nnnn}', '120'], ['{nnnn}', '0000'], ['{nnnn}', '00120'], ['{nnnn}', 'F0120'], ['F{jjjj}-{nnnn}', 'F2025/0042'], ['F{jjjj}-{nnnn}', 'f2025-0042'],
      ['{jj}.{nnn}', '26x007'], ['{nnn}/{jj}/{jjjj}', '007/25/2026'], ['{nnnn}', '99999999999999999999'],
    ] as const) expect(at(format, number), `${format} ${number}`).toBeNull();
  });
});
