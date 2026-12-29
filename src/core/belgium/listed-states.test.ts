import { describe, expect, it } from 'vitest';
import { STATE_LISTS, formState, listedInYear, listedOn, payeeTotals } from './listed-states';

describe('listed States (BE81)', () => {
  it('has a source for each list and no gap or overlap between the versions of the EU list', () => {
    for (const l of STATE_LISTS) {
      expect(l.source).toMatch(/https:\/\//);
      expect(new Set(l.countries).size).toBe(l.countries.length);
      for (const c of l.countries) expect(c).toMatch(/^[A-Z]{2}$/);
    }
    const eu = STATE_LISTS.filter((l) => l.list === 'eu');
    eu.slice(1).forEach((l, i) => expect(Date.parse(l.from) - Date.parse(eu[i]!.until!)).toBe(86_400_000));
    expect(eu.at(-1)!.until).toBeNull();
  });

  it('goes by the day of the payment', () => {
    expect(listedOn('VN', '2026-02-16')).toEqual([]);
    expect(listedOn('VN', '2026-02-17')).toEqual(['eu']);
    expect(listedOn('VN', '2026-10-09')).toEqual([]);
    expect(listedOn('VU', '2026-06-01')).toEqual(['be', 'eu']);
    expect(listedOn('FR', '2026-06-01')).toEqual([]);
    expect(listedInYear('VN', 2026)).toBe(true);
    expect(listedInYear('VN', 2027)).toBe(false);
  });

  it('counts a country the user added, only on the days it was added for', () => {
    const added = [{ country: 'MT', from: '2026-01-01', until: '2026-06-30', source: 'x' }];
    expect(listedOn('MT', '2026-06-30', added)).toEqual(['added']);
    expect(listedOn('MT', '2026-07-01', added)).toEqual([]);
    expect(listedInYear('MT', 2027, added)).toBe(false);
  });

  it('adds payments and the higher debt, and lets the confirmed country decide', () => {
    const facts = { suggested: ['BE', 'AE'], confirmed: null, payments: [{ date: '2026-03-01', amountCents: 100 }, { date: '2026-04-01', amountCents: 50 }], debtStartCents: 10, debtEndCents: 40 };
    expect(payeeTotals(facts, 2026)).toEqual({ paidCents: 150, debtIncreaseCents: 30, countingCents: 180, lists: [['be'], ['be']] });
    expect(payeeTotals({ ...facts, confirmed: 'BE' }, 2026)).toMatchObject({ countingCents: 0 });
    // A lower debt was a payment already; it takes nothing off.
    expect(payeeTotals({ ...facts, debtEndCents: 0 }, 2026).countingCents).toBe(150);
  });

  it('is due from exactly 100,000 euros, and only on confirmed countries', () => {
    expect(formState(100_000_00, 0)).toBe('due');
    expect(formState(99_999_99, 0)).toBe('below');
    expect(formState(99_999_99, 1)).toBe('check');
    expect(formState(0, 200_000_00)).toBe('check');
  });
});
