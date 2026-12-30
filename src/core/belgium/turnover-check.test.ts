import { describe, expect, it } from 'vitest';
import { type TurnoverLine, openFingerprint, turnoverCheck } from './turnover-check';

// The turnover of a year in the books beside its VAT returns (BE91), with invented bookings.

let no = 0;
const line = (over: Partial<TurnoverLine> = {}): TurnoverLine => {
  no += 1;
  return {
    entryId: `e${no}`, entryNo: no, date: '2025-05-05', vatDate: over.date ?? '2025-05-05', sourceType: 'sales_invoice', sourceId: null, description: 'Factuur',
    accountCode: '700000', accountName: 'Omzet', amountCents: -10_000, codeWithoutGrid: false, vatRubric: '03', vatComponent: 'base', moves: null, ...over,
  };
};
const quarters = [['01-01', '03-31'], ['04-01', '06-30'], ['07-01', '09-30'], ['10-01', '12-31']].map(([a, b]) => ({ start: `2025-${a}`, end: `2025-${b}` }));
const check = (lines: TurnoverLine[], periods = quarters) => {
  const c = turnoverCheck(2025, lines, periods);
  // The property that makes it a check: nothing is left over.
  expect(c.differenceCents).toBe(c.booksCents - c.returnsCents);
  expect(c.explainedCents + c.openCents).toBe(c.differenceCents);
  for (const g of c.groups) expect(g.items.reduce((a, i) => a + i.differenceCents, 0)).toBe(g.differenceCents);
  expect(c.periods.reduce((a, p) => a + p.booksCents, 0)).toBe(c.booksCents);
  expect(c.periods.reduce((a, p) => a + p.returnsCents, 0)).toBe(c.returnsCents);
  return c;
};
const reasons = (c: ReturnType<typeof check>) => c.groups.map((g) => [g.reason, g.account.split(' ')[0], g.differenceCents]);

describe('turnover beside the VAT returns', () => {
  it('sales in every grid less credit notes agree, per quarter', () => {
    const c = check([
      line({ date: '2025-01-10' }),
      line({ vatRubric: '01', amountCents: -2_000 }),
      line({ vatRubric: '45', amountCents: -3_000 }),
      line({ vatRubric: '44', amountCents: -4_000, accountCode: '700100' }),
      line({ vatRubric: '49', amountCents: 1_000 }),
      line({ vatRubric: '48', amountCents: 500, accountCode: '700100' }),
    ]);
    expect(c).toMatchObject({ booksCents: 17_500, returnsCents: 17_500, differenceCents: 0, groups: [], grids: { '03': 10_000, '01': 2_000, '45': 3_000, '44': 4_000, '49': 1_000, '48': 500 } });
    expect(c.periods.map((p) => [p.booksCents, p.returnsCents])).toEqual([[10_000, 10_000], [7_500, 7_500], [0, 0], [0, 0]]);
  });

  it('works with monthly returns, where booking and VAT date can be in different months', () => {
    const months = Array.from({ length: 12 }, (_, i) => {
      const m = String(i + 1).padStart(2, '0');
      return { start: `2025-${m}-01`, end: `2025-${m}-${new Date(Date.UTC(2025, i + 1, 0)).getUTCDate()}` };
    });
    const c = check([line({ date: '2025-02-01', vatDate: '2025-01-31' })], months);
    expect(c.differenceCents).toBe(0);
    expect(c.periods.slice(0, 2).map((p) => [p.booksCents, p.returnsCents])).toEqual([[0, 10_000], [10_000, 0]]);
  });

  it('explains what counts in another year, on either side', () => {
    const c = check([line({ date: '2025-12-31', vatDate: '2026-01-05', amountCents: -700 }), line({ date: '2024-12-31', vatDate: '2025-01-05', amountCents: -300 }), line({ date: '2024-06-01', vatDate: '2024-06-01' })]);
    expect(reasons(c)).toEqual([['in_other_return', '700000', 700], ['from_other_year', '700000', -300]]);
    expect(c.openCents).toBe(0);
  });

  it('explains accruals, exempt sales and other income, and asks about the rest', () => {
    const none = { vatRubric: null, vatComponent: null };
    const c = check([
      line({ ...none, moves: 'accrual', amountCents: 400, sourceType: 'manual' }),
      line({ ...none, moves: 'asset_sale', amountCents: 50, sourceType: 'manual' }),
      line({ ...none, codeWithoutGrid: true, amountCents: -600 }),
      line({ accountCode: '741000', accountName: 'Meerwaarden', amountCents: -5_000 }),
      line({ accountCode: '499000', accountName: 'Wachtrekening', amountCents: -800 }),
      line({ ...none, amountCents: -900, sourceType: 'bank_transaction' }),
    ]);
    expect(reasons(c)).toEqual([['accrual', '700000', -400], ['asset_sale', '700000', -50], ['outside_return', '700000', 600], ['other_income', '741000', -5_000], ['balance_account', '499000', -800], ['no_vat_code', '700000', 900]]);
    expect(c).toMatchObject({ explainedCents: -4_850, openCents: 100 });
    expect(openFingerprint(c)).toBe('balance_account:499000:-800,no_vat_code:700000:900');
  });

  it('leaves out VAT itself, purchases, VAT corrections and the closing entry', () => {
    const c = check([
      line({ accountCode: '451000', vatRubric: '54', vatComponent: 'vat', amountCents: -2_100 }),
      line({ accountCode: '612000', vatRubric: 'IN', amountCents: 5_000 }),
      line({ accountCode: '451000', vatRubric: '61', vatComponent: 'vat', amountCents: -100 }),
      line({ sourceType: 'year_close', vatRubric: null, vatComponent: null, amountCents: 10_000, date: '2025-12-31' }),
    ]);
    expect(c).toMatchObject({ booksCents: 0, returnsCents: 0, groups: [] });
  });

  it('a purchase code on a turnover account is not a sale', () => {
    expect(reasons(check([line({ vatRubric: 'IN', amountCents: 1_000 })]))).toEqual([['no_vat_code', '700000', -1_000]]);
  });

  it('an entry and its reversal need no explanation', () => {
    const none = { vatRubric: null, vatComponent: null };
    expect(check([line({ ...none }), line({ ...none, amountCents: 10_000 })]).groups).toEqual([]);
  });

  it('stays exact with large amounts', () => {
    expect(check([line({ amountCents: -900_000_000_000_001 }), line({ amountCents: -1 })]).booksCents).toBe(900_000_000_000_002);
  });
});
