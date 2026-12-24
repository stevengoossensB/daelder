import { describe, expect, it } from 'vitest';
import {
  canSwitchVatPeriod,
  isNonWorkingDay,
  parseVatPeriodCode,
  previousVatPeriod,
  shiftDate,
  vatPeriod,
  vatPeriodCode,
  vatPeriodFromRange,
  vatPeriodLabel,
  vatPeriodOf,
  vatPeriodsOfYear,
  vatPeriodsToClose,
  vatPeriodsWithClosed,
  belgianVatReturnDueDate,
} from './periods';

describe('VAT periods', () => {
  it.each([
    ['2026-01-01', 'quarter', 1, '2026-01-01', '2026-03-31'],
    ['2026-03-31', 'quarter', 1, '2026-01-01', '2026-03-31'],
    ['2026-04-01', 'quarter', 2, '2026-04-01', '2026-06-30'],
    ['2028-12-31', 'quarter', 4, '2028-10-01', '2028-12-31'],
    ['2028-02-29', 'month', 2, '2028-02-01', '2028-02-29'],
    ['2026-02-28', 'month', 2, '2026-02-01', '2026-02-28'],
    ['2026-12-31', 'month', 12, '2026-12-01', '2026-12-31'],
  ] as const)('%s is in %s %i', (date, kind, number, start, end) => {
    const p = vatPeriodOf(date, kind);
    expect(p).toEqual({ kind, year: Number(date.slice(0, 4)), number, start, end });
    expect(vatPeriodFromRange(start, end)).toEqual(p);
    expect(parseVatPeriodCode(vatPeriodCode(p))).toEqual(p);
  });

  it('refuses what is not a period', () => {
    expect(() => vatPeriod('quarter', 2026, 5)).toThrow();
    expect(() => vatPeriod('month', 2026, 13)).toThrow();
    expect(() => vatPeriodOf('2026-02-30', 'month')).toThrow();
    expect(vatPeriodFromRange('2026-01-01', '2026-02-28')).toBeNull();
    expect(vatPeriodFromRange('2026-02-01', '2026-04-30')).toBeNull();
    for (const code of ['2026-Q5', '2026-13', '2026', '2026-1', '']) expect(parseVatPeriodCode(code)).toBeNull();
  });

  it('names and previous periods', () => {
    expect(vatPeriodLabel(vatPeriod('quarter', 2026, 2))).toBe('kwartaal 2 2026');
    expect(vatPeriodLabel(vatPeriod('month', 2026, 5))).toBe('mei 2026');
    expect(vatPeriodCode(vatPeriod('month', 2026, 5))).toBe('2026-05');
    expect(vatPeriodCode(previousVatPeriod(vatPeriod('quarter', 2026, 1)))).toBe('2025-Q4');
    expect(vatPeriodCode(previousVatPeriod(vatPeriod('month', 2026, 1)))).toBe('2025-12');
  });

  it('shiftDate crosses months, years and leap days', () => {
    expect(shiftDate('2026-04-01', -1)).toBe('2026-03-31');
    expect(shiftDate('2027-01-01', -1)).toBe('2026-12-31');
    expect(shiftDate('2028-02-28', 1)).toBe('2028-02-29');
  });
});

describe('deadlines of the return (BE5)', () => {
  it.each([
    ['quarter', 2026, 1, '2026-04-27'], // moved by the tax administration
    ['quarter', 2026, 2, '2026-07-25'], // a Saturday: a quarterly deadline does not move
    ['quarter', 2026, 3, '2026-10-25'],
    ['quarter', 2026, 4, '2027-01-25'],
    ['month', 2026, 1, '2026-02-20'],
    ['month', 2026, 5, '2026-06-22'], // 20 June 2026 is a Saturday
    ['month', 2026, 8, '2026-09-21'], // 20 September 2026 is a Sunday
    ['month', 2026, 12, '2027-01-20'],
  ] as const)('%s %i-%i is due %s', (kind, year, number, due) => {
    expect(belgianVatReturnDueDate(vatPeriod(kind, year, number))).toBe(due);
  });

  it('knows weekends and Belgian public holidays', () => {
    // Easter Monday, Ascension Day and Whit Monday of 2026.
    for (const d of ['2026-04-06', '2026-05-14', '2026-05-25', '2026-07-21', '2026-11-11', '2026-12-25', '2026-12-26']) expect([d, isNonWorkingDay(d)]).toEqual([d, true]);
    for (const d of ['2026-04-07', '2026-05-15', '2026-12-24', '2026-11-02']) expect([d, isNonWorkingDay(d)]).toEqual([d, false]);
  });
});

describe('the periods of a year', () => {
  const codes = (ps: readonly Parameters<typeof vatPeriodCode>[0][]) => ps.map(vatPeriodCode);

  it('needs closing from the start of the bookkeeping', () => {
    const q = vatPeriodsOfYear(2026, 'quarter');
    expect(vatPeriodsToClose(q, null)).toHaveLength(4);
    expect(codes(vatPeriodsToClose(q, '2026-05-10'))).toEqual(['2026-Q2', '2026-Q3', '2026-Q4']);
    expect(codes(vatPeriodsToClose(vatPeriodsOfYear(2026, 'month'), '2026-11-30'))).toEqual(['2026-11', '2026-12']);
    expect(vatPeriodsToClose(q, '2027-01-01')).toEqual([]);
  });

  it('keeps closed periods as they were filed after a switch', () => {
    const q1 = { start: '2026-01-01', end: '2026-03-31' };
    expect(codes(vatPeriodsWithClosed(2026, 'month', [q1])).slice(0, 3)).toEqual(['2026-Q1', '2026-04', '2026-05']);
    const months = [1, 2, 3].map((m) => vatPeriod('month', 2026, m));
    expect(codes(vatPeriodsWithClosed(2026, 'quarter', months))).toEqual(['2026-01', '2026-02', '2026-03', '2026-Q2', '2026-Q3', '2026-Q4']);
  });

  it('switches to quarters only after a whole quarter', () => {
    expect(canSwitchVatPeriod('month', '2026-03-31')).toBe(true);
    expect(canSwitchVatPeriod('quarter', '2026-03-31')).toBe(true);
    expect(canSwitchVatPeriod('quarter', '2026-04-30')).toBe(false);
    expect(canSwitchVatPeriod('quarter', null)).toBe(true);
  });
});
