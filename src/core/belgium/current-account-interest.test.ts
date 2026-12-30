import { describe, expect, it } from 'vitest';
import { currentAccountInterest, interestEntry, marketRateBps, monthlyRate, referenceRateBps } from './current-account-interest';

// Interest on the current account of the director (BE93). Debit is positive: the director owes the company.

const base = { openingCents: 0, movements: [], debitRateBps: null, creditRateBps: null, limitCents: null };

describe('the daily balance', () => {
  it('counts the days on both sides when the sign changes', () => {
    // 1/1-31/1: debit 10.000,00 (31 days). 1/2-31/12: credit 5.000,00 (334 days).
    const r = currentAccountInterest({ ...base, year: 2025, openingCents: 1_000_000, movements: [{ date: '2025-02-01', cents: -1_500_000 }], debitRateBps: 557, creditRateBps: 400 });
    expect(r.periods).toEqual([
      { from: '2025-01-01', to: '2025-01-31', days: 31, balanceCents: 1_000_000 },
      { from: '2025-02-01', to: '2025-12-31', days: 334, balanceCents: -500_000 },
    ]);
    expect([r.debitDays, r.creditDays]).toEqual([31, 334]);
    // 10.000 x 5,57% x 31/365 = 47,3068 and 5.000 x 4% x 334/365 = 183,0137.
    expect([r.debitInterestCents, r.creditInterestCents]).toEqual([4_731, 18_301]);
    expect(r.endCents).toBe(-500_000);
  });

  it('divides by 366 in a leap year and counts 29 February', () => {
    // 6.100,00 from 1/2 to 29/2: 29 days. 6.100 x 6% x 29/366 = 29,00.
    const m = [{ date: '2024-02-01', cents: 610_000 }, { date: '2024-03-01', cents: -610_000 }];
    const r = currentAccountInterest({ ...base, year: 2024, movements: m, debitRateBps: 600 });
    expect([r.debitDays, r.debitInterestCents]).toEqual([29, 2_900]);
    // 7.300 x 6% x 28/365 = 33,60 in a normal year.
    const n = [{ date: '2025-02-01', cents: 730_000 }, { date: '2025-03-01', cents: -730_000 }];
    expect(currentAccountInterest({ ...base, year: 2025, movements: n, debitRateBps: 600 }).debitInterestCents).toBe(3_360);
  });

  it('takes the balance at the end of each day and rounds once', () => {
    const m = [{ date: '2025-01-01', cents: 100 }, { date: '2025-06-01', cents: 5_000 }, { date: '2025-06-01', cents: -5_000 }];
    const r = currentAccountInterest({ ...base, year: 2025, movements: m, debitRateBps: 557 });
    expect(r.periods).toHaveLength(1);
    expect(r.debitInterestCents).toBe(6);
  });

  it('stops at a day in a year that is not over', () => {
    const r = currentAccountInterest({ ...base, year: 2025, until: '2025-03-31', openingCents: 365_000, debitRateBps: 1_000 });
    expect([r.debitDays, r.debitInterestCents]).toEqual([90, 9_000]);
  });

  it('gives no interest without a rate, and never fills one in', () => {
    const r = currentAccountInterest({ ...base, year: 2026, openingCents: 1_000_000 });
    expect(r).toMatchObject({ debitDays: 365, debitInterestCents: null, creditInterestCents: null, benefitCents: null });
    expect(referenceRateBps(2026)).toBeNull();
    expect(referenceRateBps(2025)).toBe(557);
    expect(marketRateBps(2026)).toBe(600);
    expect(marketRateBps(2027)).toBeNull();
  });
});

describe('the benefit in kind', () => {
  it('cuts the monthly rate after three decimals', () => {
    expect(monthlyRate(714)).toBe(595);
    expect(monthlyRate(543)).toBe(452);
    expect(monthlyRate(557)).toBe(464);
  });

  it('takes the average of the first and the last day of each month, less what was charged', () => {
    // 10.000 all year: 12 x 0,464% = 556,80. Without interest that is the benefit.
    const all = { ...base, year: 2025, openingCents: 1_000_000 };
    expect(currentAccountInterest({ ...all, debitRateBps: 0 })).toMatchObject({ debitInterestCents: 0, benefitCents: 55_680 });
    expect(currentAccountInterest({ ...all, debitRateBps: 300 })).toMatchObject({ debitInterestCents: 30_000, benefitCents: 25_680 });
    expect(currentAccountInterest({ ...all, debitRateBps: 557 }).benefitCents).toBe(0);
  });

  it('counts a credit balance as zero', () => {
    // January: from 1.000 debit to 3.000 credit is an average of 500; the other months are 0.
    const r = currentAccountInterest({ ...base, year: 2025, openingCents: 100_000, movements: [{ date: '2025-01-20', cents: -400_000 }], debitRateBps: 0 });
    expect(r.benefitCents).toBe(232);
  });
});

describe('credit interest that counts as a dividend', () => {
  const credit = { ...base, year: 2025, openingCents: -10_000_000 };
  it('is what lies above the market rate', () => {
    expect(currentAccountInterest({ ...credit, creditRateBps: 708 })).toMatchObject({ creditInterestCents: 708_000, dividendPartCents: 0 });
    expect(currentAccountInterest({ ...credit, creditRateBps: 808 })).toMatchObject({ creditInterestCents: 808_000, dividendPartCents: 100_000 });
  });
  it('and what is paid on the part above reserves and capital', () => {
    expect(currentAccountInterest({ ...credit, creditRateBps: 500, limitCents: 6_000_000 })).toMatchObject({ creditInterestCents: 500_000, dividendPartCents: 200_000 });
    expect(currentAccountInterest({ ...credit, creditRateBps: 808, limitCents: 6_000_000 }).dividendPartCents).toBe(808_000 - 424_800);
    expect(currentAccountInterest({ ...credit, creditRateBps: 500, limitCents: -5 }).dividendPartCents).toBe(500_000);
  });
  it('is unknown for a year without a market rate', () => {
    expect(currentAccountInterest({ ...credit, year: 2027, creditRateBps: 500 }).dividendPartCents).toBeNull();
  });
});

describe('the entry', () => {
  it('shows the withholding tax apart and balances', () => {
    const lines = interestEntry(4_731, 18_301);
    expect(lines).toEqual([
      { account: 'current', cents: 4_731, description: 'Debetrente' },
      { account: 'income', cents: -4_731, description: 'Debetrente' },
      { account: 'cost', cents: 18_301, description: 'Creditrente, bruto' },
      { account: 'withholding', cents: -5_490, description: 'Roerende voorheffing 30%' },
      { account: 'current', cents: -12_811, description: 'Creditrente, netto' },
    ]);
    expect(lines.reduce((n, l) => n + l.cents, 0)).toBe(0);
    expect(interestEntry(0, 0)).toEqual([]);
  });
});
