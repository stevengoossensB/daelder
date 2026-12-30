import { describe, expect, it } from 'vitest';
import { LoanError, addMonths, effectiveInstalments, loanAtYearEnd, loanInstalments, loanPaymentLines, parseSchedule, splitPrincipal, takeOwnSchedule } from './loans';

// Loans with their repayment schedule (BE94).

const plan = { principalCents: 1_000_000, rateMilli: 0, method: 'equal_capital' as const, count: 3, monthsPer: 1, firstDueOn: '2025-01-31' };
const sum = (xs: readonly { principalCents: number }[]) => xs.reduce((n, x) => n + x.principalCents, 0);

describe('the schedule', () => {
  it('equal instalments: the usual annuity, and exactly zero at the end', () => {
    // 10.000 at 6% in 12 months: 860,66 per month; 50,00 interest in the first.
    const s = loanInstalments({ ...plan, rateMilli: 6_000, method: 'equal_instalments', count: 12 });
    expect(s[0]).toEqual({ dueOn: '2025-01-31', principalCents: 81_066, interestCents: 5_000 });
    expect(s.slice(0, 11).every((x) => x.principalCents + x.interestCents === 86_066)).toBe(true);
    expect(sum(s)).toBe(1_000_000);
    expect(Math.abs(s[11]!.principalCents + s[11]!.interestCents - 86_066)).toBeLessThan(12);
  });

  it('equal capital: the rounding is in the last one', () => {
    const s = loanInstalments({ ...plan, rateMilli: 12_000 });
    expect(s.map((x) => [x.principalCents, x.interestCents])).toEqual([[333_333, 10_000], [333_333, 6_667], [333_334, 3_333]]);
  });

  it('at the end: only interest until the last day', () => {
    const s = loanInstalments({ ...plan, rateMilli: 4_125, method: 'at_end', count: 2, monthsPer: 12 });
    expect(s).toEqual([{ dueOn: '2025-01-31', principalCents: 0, interestCents: 41_250 }, { dueOn: '2026-01-31', principalCents: 1_000_000, interestCents: 41_250 }]);
  });

  it('keeps the last day of the month, also in a leap year', () => {
    expect([1, 2, 13].map((n) => addMonths('2024-01-31', n))).toEqual(['2024-02-29', '2024-03-31', '2025-02-28']);
    expect(loanInstalments(plan).map((x) => x.dueOn)).toEqual(['2025-01-31', '2025-02-28', '2025-03-31']);
  });

  it('works without interest, for long terms, and always ends at zero', () => {
    expect(loanInstalments({ ...plan, method: 'equal_instalments' }).map((x) => x.principalCents)).toEqual([333_333, 333_333, 333_334]);
    for (const principalCents of [1, 7, 99_999, 123_456_789]) for (const method of ['equal_instalments', 'equal_capital', 'at_end'] as const) for (const count of [1, 2, 360]) {
      const s = loanInstalments({ ...plan, principalCents, method, count, rateMilli: 3_375 });
      expect(sum(s)).toBe(principalCents);
      expect(s.every((x) => x.principalCents >= 0 && x.interestCents >= 0)).toBe(true);
    }
  });

  it('refuses what cannot be', () => {
    for (const bad of [{ principalCents: 0 }, { count: 0 }, { count: 601 }, { rateMilli: -1 }, { monthsPer: 0 }]) expect(() => loanInstalments({ ...plan, ...bad })).toThrow(LoanError);
  });
});

describe('the schedule of the bank', () => {
  it('is read from pasted lines', () => {
    expect(parseSchedule('Datum;Kapitaal;Rente\n31/01/2025;1.000,50;12,34\n\n2025-02-28\t999,50\t0')).toEqual([{ dueOn: '2025-01-31', principalCents: 100_050, interestCents: 1_234 }, { dueOn: '2025-02-28', principalCents: 99_950, interestCents: 0 }]);
    expect(() => parseSchedule('31/01/2025;1.000,50;12,34\n31/02/2025;1;1')).toThrow('Regel 2');
    expect(() => parseSchedule('31/01/2025;1.000,50')).toThrow('Regel 1');
  });
  it('has to repay the whole loan, in order of date', () => {
    const ok = [{ dueOn: '2025-01-31', principalCents: 60, interestCents: 1 }, { dueOn: '2025-02-28', principalCents: 40, interestCents: 1 }];
    expect(takeOwnSchedule(ok, 100)).toEqual(ok);
    expect(() => takeOwnSchedule(ok, 101)).toThrow('schedule_total');
    expect(() => takeOwnSchedule([...ok].reverse(), 100)).toThrow('schedule_order');
    expect(() => takeOwnSchedule([], 100)).toThrow('schedule_order');
  });
});

describe('a new schedule', () => {
  it('replaces the old one from its date on', () => {
    const old = { fromOn: '2025-01-01', instalments: loanInstalments(plan) };
    const next = { fromOn: '2025-02-15', instalments: loanInstalments({ ...plan, principalCents: 500_000, count: 2, firstDueOn: '2025-03-31' }) };
    expect(effectiveInstalments([old, next]).map((x) => [x.dueOn, x.principalCents])).toEqual([['2025-01-31', 333_333], ['2025-02-28', 333_333], ['2025-03-31', 333_334]].slice(0, 1).concat([['2025-03-31', 250_000], ['2025-04-30', 250_000]]));
  });
});

describe('the end of the year', () => {
  // 6.000,00 capital per year on 1 July, eight years, 365,00 interest each time.
  const yearly = Array.from({ length: 8 }, (_, i) => ({ dueOn: `${2025 + i}-07-01`, principalCents: 600_000, interestCents: 36_500, paid: i === 0 }));

  it('gives what falls due within a year, after five years, and the interest until 31 December', () => {
    const r = loanAtYearEnd({ year: 2025, startOn: '2024-07-01', instalments: yearly, shortCents: 0 });
    // From 1 July to 31 December are 183 of the 365 days.
    expect(r).toEqual({ remainingCents: 4_200_000, withinYearCents: 600_000, overFiveYearsCents: 1_200_000, reclassCents: 600_000, interestCents: 18_300 });
  });

  it('counts an instalment that is late as due within the year, and what is on the short account already', () => {
    const late = yearly.map((x) => ({ ...x, paid: false }));
    expect(loanAtYearEnd({ year: 2025, startOn: '2024-07-01', instalments: late, shortCents: 600_000 })).toMatchObject({ withinYearCents: 1_200_000, reclassCents: 600_000 });
  });

  it('has no interest to add when the next instalment is paid, or for a loan that is over', () => {
    const early = yearly.map((x, i) => ({ ...x, paid: i < 2 }));
    expect(loanAtYearEnd({ year: 2025, startOn: '2024-07-01', instalments: early, shortCents: 0 }).interestCents).toBe(0);
    expect(loanAtYearEnd({ year: 2040, startOn: '2024-07-01', instalments: yearly.map((x) => ({ ...x, paid: true })), shortCents: 0 })).toEqual({ remainingCents: 0, withinYearCents: 0, overFiveYearsCents: 0, reclassCents: 0, interestCents: 0 });
  });
});

describe('a repayment', () => {
  it('takes the short account first', () => {
    expect(splitPrincipal(500, 300)).toEqual({ shortCents: 300, longCents: 200 });
    expect(splitPrincipal(500, 0)).toEqual({ shortCents: 0, longCents: 500 });
    expect(splitPrincipal(100, 300)).toEqual({ shortCents: 100, longCents: 0 });
  });
  it('is booked against the bank and balances', () => {
    const accounts = { bank: 'b', long: 'l', short: 's', interest: 'i' };
    expect(loanPaymentLines({ amountCents: -550, interestCents: 50, shortBalanceCents: 300, accounts })).toEqual([{ accountId: 'b', amountCents: -550 }, { accountId: 's', amountCents: 300 }, { accountId: 'l', amountCents: 200 }, { accountId: 'i', amountCents: 50 }]);
    expect(() => loanPaymentLines({ amountCents: 550, interestCents: 0, shortBalanceCents: 0, accounts })).toThrow(LoanError);
    expect(() => loanPaymentLines({ amountCents: -550, interestCents: 551, shortBalanceCents: 0, accounts })).toThrow(LoanError);
  });
});
