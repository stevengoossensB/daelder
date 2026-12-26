import { describe, expect, it } from 'vitest';
import { AccrualError, type AccrualInput, accrualAccountCode, buildAccrual, partAfter } from './accruals';

// BE31: two entries that together change nothing, and per year move exactly the chosen part.

const base: AccrualInput = { direction: 'next', bookedOn: '2025-11-15', bookedCents: 120_000, movedCents: 0, amountCents: 100_000, accountId: 'pl', accrualAccountId: 'accrual' };
const amounts = (over: Partial<AccrualInput>) => {
  const { first, second } = buildAccrual({ ...base, ...over });
  return [first, second].map((e) => [e.date, ...e.lines.map((l) => l.amountCents)]);
};

describe('an accrual', () => {
  it('moves a cost or income to the next year', () => {
    expect(amounts({})).toEqual([['2025-12-31', -100_000, 100_000], ['2026-01-01', 100_000, -100_000]]);
    // Income is a credit.
    expect(amounts({ bookedCents: -120_000 })).toEqual([['2025-12-31', 100_000, -100_000], ['2026-01-01', -100_000, 100_000]]);
  });

  it('moves a part to the year before the booking', () => {
    expect(amounts({ direction: 'previous', bookedOn: '2026-01-20' })).toEqual([['2025-12-31', 100_000, -100_000], ['2026-01-01', -100_000, 100_000]]);
  });

  it('uses the account of the minimum chart for each case', () => {
    expect([accrualAccountCode('expense', 'next'), accrualAccountCode('revenue', 'previous'), accrualAccountCode('expense', 'previous'), accrualAccountCode('revenue', 'next')]).toEqual(['490000', '491000', '492000', '493000']);
  });

  it('never moves more than was booked', () => {
    const code = (over: Partial<AccrualInput>) => {
      try {
        buildAccrual({ ...base, ...over });
      } catch (e) {
        return e instanceof AccrualError ? e.code : e;
      }
      return null;
    };
    expect(code({ amountCents: 120_000 })).toBeNull();
    expect(code({ amountCents: 120_001 })).toBe('too_much');
    expect(code({ movedCents: 20_001 })).toBe('too_much');
    expect(code({ amountCents: 0 })).toBe('invalid_amount');
    expect(code({ amountCents: 0.5 })).toBe('invalid_amount');
    expect(code({ bookedCents: 0 })).toBe('nothing_booked');
  });

  it('calculates the part after the year end by the day', () => {
    // 1 October 2025 to 30 September 2026: 273 of 365 days are in 2026.
    expect(partAfter(120_000, '2025-10-01', '2026-09-30', '2025-12-31')).toBe(89_753);
    expect(partAfter(120_000, '2026-01-01', '2026-12-31', '2025-12-31')).toBe(120_000);
    expect(partAfter(120_000, '2025-01-01', '2025-12-31', '2025-12-31')).toBe(0);
    expect(partAfter(-1000, '2025-12-31', '2026-01-01', '2025-12-31')).toBe(-500);
    expect(() => partAfter(1000, '2026-01-01', '2025-01-01', '2025-12-31')).toThrow(AccrualError);
  });
});
