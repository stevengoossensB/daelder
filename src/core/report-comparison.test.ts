import { describe, expect, it } from 'vitest';
import { compareAccounts, dayYearBefore, periodYearBefore } from './report-comparison';

const row = (id: string, code: string, amountCents: number) => ({ accountId: id, code, name: `Rekening ${code}`, amountCents });

describe('the period a year before', () => {
  it.each([
    ['2025-01-01', '2025-12-31', '2024-01-01', '2024-12-31'],
    ['2025-04-01', '2025-06-30', '2024-04-01', '2024-06-30'],
    // The last day of February stays the last day.
    ['2025-02-01', '2025-02-28', '2024-02-01', '2024-02-29'],
    ['2024-02-01', '2024-02-29', '2023-02-01', '2023-02-28'],
    ['2024-02-10', '2024-02-28', '2023-02-10', '2023-02-28'],
  ])('of %s to %s is %s to %s', (from, to, f, t) => {
    expect(periodYearBefore({ from, to })).toEqual({ from: f, to: t });
  });
  it('of a day is the same day', () => {
    expect([dayYearBefore('2025-06-15'), dayYearBefore('2024-02-29'), dayYearBefore('2025-12-31')]).toEqual(['2024-06-15', '2023-02-28', '2024-12-31']);
  });
});

describe('compareAccounts', () => {
  it('has every account of either year, by code, with the difference', () => {
    expect(compareAccounts([row('b', '700100', 500), row('c', '700200', -50)], [row('a', '700000', 300), row('b', '700100', 800)])).toEqual([
      { ...row('a', '700000', 0), previousCents: 300, differenceCents: -300 },
      { ...row('b', '700100', 500), previousCents: 800, differenceCents: -300 },
      { ...row('c', '700200', -50), previousCents: 0, differenceCents: -50 },
    ]);
  });
});
