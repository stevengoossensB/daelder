import { describe, expect, it } from 'vitest';
import { currencyMovement, positionOf, valuationOf } from './currency';

const m = (foreignCents: number, euroCents: number) => ({ foreignCents, euroCents });

describe('currency positions', () => {
  it('adds at the value of the day and takes off at the average cost', () => {
    const p = positionOf([m(100_000, 90_000), m(100_000, 94_000)]);
    expect(p).toEqual({ foreignCents: 200_000, euroCents: 184_000 });
    expect(currencyMovement(p, 50_000, 45_500)).toEqual({ euroCents: 45_500, realisedCents: 0 });
    // Average 0,92: 500,00 costs 460,00 and is worth 475,00, so a gain of 15,00
    expect(currencyMovement(p, -50_000, -47_500)).toEqual({ euroCents: -46_000, realisedCents: -1_500 });
    // The last bit takes what is left, so no cent stays behind
    expect(currencyMovement({ foreignCents: 3, euroCents: 2 }, -3, -5)).toEqual({ euroCents: -2, realisedCents: -3 });
  });

  it('works the other way round for a loan', () => {
    const loan = positionOf([m(-100_000, -90_000)]);
    expect(currencyMovement(loan, -10_000, -9_500)).toEqual({ euroCents: -9_500, realisedCents: 0 });
    // Repaying 500,00 that was borrowed at 0,90 costs 480,00: a loss of 30,00
    expect(currencyMovement(loan, 50_000, 48_000)).toEqual({ euroCents: 45_000, realisedCents: 3_000 });
  });

  it('refuses to go through zero', () => {
    expect(() => currencyMovement({ foreignCents: 100, euroCents: 90 }, -101, -91)).toThrow('meer dan');
  });

  it('nets the unrealised differences of one currency: a loss counts, a gain waits', () => {
    // 1 EUR = 1,25 USD: 1.000,00 USD is 800,00
    const bank = { key: 'bank', foreignCents: 100_000, euroCents: 90_000 };
    const loan = { key: 'loan', foreignCents: -100_000, euroCents: -95_000 };
    expect(valuationOf([bank], 1_250_000)).toEqual({ adjustments: [{ key: 'bank', closingCents: 80_000, differenceCents: -10_000 }], netCents: -10_000 });
    expect(valuationOf([bank, loan], 1_250_000)).toEqual({ adjustments: [{ key: 'bank', closingCents: 80_000, differenceCents: -10_000 }, { key: 'loan', closingCents: -80_000, differenceCents: 15_000 }], netCents: 5_000 });
  });
});
