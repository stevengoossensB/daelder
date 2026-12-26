import { describe, expect, it } from 'vitest';
import { type AssetPlan, AssetError, accumulatedAt, assertAssetPlan, buildDepreciationEntry, buildDisposalEntry, chargeOf, depreciationCodeFor, depreciationSchedule, isAssetAccountCode } from './fixed-assets';

// BE30: straight-line depreciation in integer cents. Expected amounts are calculated by hand.

const plan = (over: Partial<AssetPlan> = {}): AssetPlan => ({ costCents: 300_000, residualCents: 0, inUseOn: '2025-01-01', lifeMonths: 36, rateBps: null, firstYear: 'pro_rata', openingDepreciatedCents: 0, openingYear: null, ...over });
const charges = (p: AssetPlan) => depreciationSchedule(p).map((s) => [s.year, s.chargeCents]);

describe('the depreciation schedule', () => {
  it('spreads the cost evenly when the asset is used from 1 January', () => {
    expect(depreciationSchedule(plan())).toEqual([
      { year: 2025, chargeCents: 100_000, accumulatedCents: 100_000, bookValueCents: 200_000 },
      { year: 2026, chargeCents: 100_000, accumulatedCents: 200_000, bookValueCents: 100_000 },
      { year: 2027, chargeCents: 100_000, accumulatedCents: 300_000, bookValueCents: 0 },
    ]);
  });

  it('takes the first year by the day, and the rest in a last year', () => {
    // 1 October to 31 December: 92 of 365 days of 1.000,00 is 252,05.
    expect(charges(plan({ inUseOn: '2025-10-01' }))).toEqual([[2025, 25_205], [2026, 100_000], [2027, 100_000], [2028, 74_795]]);
    // 2028 is a leap year: 31 December is 1 of 366 days.
    expect(chargeOf(plan({ inUseOn: '2028-12-31' }), 2028)).toBe(273);
  });

  it('takes a whole first year when that is the choice', () => {
    expect(charges(plan({ inUseOn: '2025-10-01', firstYear: 'full' }))).toEqual([[2025, 100_000], [2026, 100_000], [2027, 100_000]]);
  });

  it('works with a rate, and leaves the residual value on the books', () => {
    const s = depreciationSchedule(plan({ costCents: 1_100_001, residualCents: 100_000, lifeMonths: null, rateBps: 2000 }));
    expect(s).toHaveLength(5);
    expect(s.at(-1)).toMatchObject({ accumulatedCents: 1_000_001, bookValueCents: 100_000 });
  });

  it('goes on from what earlier books depreciated', () => {
    expect(charges(plan({ inUseOn: '2023-07-01', openingDepreciatedCents: 150_000, openingYear: 2024 }))).toEqual([[2025, 100_000], [2026, 50_000]]);
    expect(charges(plan({ openingDepreciatedCents: 300_000, openingYear: 2025 }))).toEqual([]);
    expect(accumulatedAt(plan({ openingDepreciatedCents: 150_000, openingYear: 2025 }), 2025)).toBe(150_000);
  });

  it('always ends on exactly the depreciable amount, whatever the amount, date and duration', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    for (let i = 0; i < 400; i++) {
      const costCents = 100 + next(10_000_000);
      const byRate = i % 3 === 0;
      const p = plan({
        costCents,
        residualCents: i % 4 === 0 ? next(costCents) : 0,
        inUseOn: new Date(Date.UTC(2020 + next(8), 0, 1 + next(365))).toISOString().slice(0, 10),
        lifeMonths: byRate ? null : 12 + next(400),
        rateBps: byRate ? 100 + next(9901) : null,
      });
      const s = depreciationSchedule(p);
      expect(s.every((y) => y.chargeCents >= 0 && Number.isInteger(y.chargeCents))).toBe(true);
      expect(s.reduce((a, y) => a + y.chargeCents, 0)).toBe(p.costCents - p.residualCents);
    }
  });

  it('refuses a plan that cannot be right', () => {
    const code = (over: Partial<AssetPlan>) => {
      try {
        assertAssetPlan(plan(over));
      } catch (e) {
        return e instanceof AssetError ? e.code : e;
      }
      return null;
    };
    expect(code({ costCents: 0 })).toBe('invalid_amount');
    expect(code({ costCents: 10.5 })).toBe('invalid_amount');
    expect(code({ residualCents: 300_000 })).toBe('residual_too_high');
    expect(code({ rateBps: 2000 })).toBe('life_or_rate');
    expect(code({ lifeMonths: null })).toBe('life_or_rate');
    expect(code({ lifeMonths: 6 })).toBe('invalid_life');
    expect(code({ lifeMonths: null, rateBps: 10_001 })).toBe('invalid_rate');
    expect(code({ inUseOn: '2025-02-30' })).toBe('invalid_date');
    expect(code({ openingDepreciatedCents: 1 })).toBe('opening_incomplete');
    expect(code({ openingDepreciatedCents: 1, openingYear: 2024 })).toBe('opening_before_use');
    expect(code({ openingDepreciatedCents: 300_001, openingYear: 2025 })).toBe('opening_too_high');
  });
});

describe('the entries', () => {
  it('puts all assets in one entry with a line per account', () => {
    expect(
      buildDepreciationEntry([
        { amountCents: 100, expenseAccountId: '630', depreciationAccountId: '240109' },
        { amountCents: 50, expenseAccountId: '630', depreciationAccountId: '241009' },
        { amountCents: 25, expenseAccountId: '630', depreciationAccountId: '240109' },
      ]).map((l) => [l.accountId, l.amountCents]),
    ).toEqual([['630', 175], ['240109', -125], ['241009', -50]]);
  });

  const accounts = { asset: 'asset', depreciation: 'dep', proceeds: 'sale', gain: '741', loss: '641' };
  const disposal = (costCents: number, accumulatedCents: number, proceedsCents: number) => {
    const r = buildDisposalEntry({ costCents, accumulatedCents, proceedsCents, accounts });
    return [r.gainCents, Object.fromEntries(r.lines.map((l) => [l.accountId, l.amountCents]))];
  };

  it('leaves only the gain or the loss of a sale', () => {
    expect(disposal(1000, 700, 500)).toEqual([200, { asset: -1000, dep: 700, sale: 500, '741': -200 }]);
    expect(disposal(1000, 700, 100)).toEqual([-200, { asset: -1000, dep: 700, sale: 100, '641': 200 }]);
    expect(disposal(1000, 700, 300)).toEqual([0, { asset: -1000, dep: 700, sale: 300 }]);
  });

  it('takes the book value as a loss when the asset is scrapped', () => {
    expect(disposal(1000, 1000, 0)).toEqual([0, { asset: -1000, dep: 1000 }]);
    expect(disposal(1000, 0, 0)).toEqual([-1000, { asset: -1000, '641': 1000 }]);
  });
});

it('knows the accounts of the standard chart', () => {
  expect(['240100', '241000', '211000'].map(depreciationCodeFor)).toEqual(['240109', '241009', '211009']);
  expect(['240100', '240109', '280000', '610000'].map(isAssetAccountCode)).toEqual([true, false, false, false]);
});
