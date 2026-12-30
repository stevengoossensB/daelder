import { describe, expect, it } from 'vitest';
import { actualMonths, budgetReport, changedBy, monthPeriod, spreadYear } from './budget';
import type { ReportAccount, ReportLine } from './reports';

const months = (o: Record<number, number>) => Array.from({ length: 12 }, (_, i) => o[i + 1] ?? 0);
const sum = (l: readonly number[]) => l.reduce((n, c) => n + c, 0);
const ACCOUNTS = [
  { id: 'r', code: '700000', name: 'Omzet', type: 'revenue', systemRole: null },
  { id: 'c', code: '612300', name: 'Kantoor', type: 'expense', systemRole: null },
  { id: 'd', code: '610000', name: 'Huur', type: 'expense', systemRole: null },
  { id: 't', code: '670000', name: 'Belasting', type: 'expense', systemRole: 'corporate_income_tax' },
  { id: 'b', code: '570000', name: 'Kas', type: 'asset', systemRole: null },
] as ReportAccount[];
const line = (accountId: string, date: string, amountCents: number, over = {}) => ({ entryId: 'e', entryNo: 1, date, vatDate: date, sourceType: 'manual', sourceId: null, fiscalYearClosingId: null, lineNo: 1, accountId, amountCents, ...over }) as unknown as ReportLine;

describe('spreadYear', () => {
  it('adds up to the year, also when it does not divide by twelve', () => {
    const m = spreadYear(100_000);
    expect(m).toHaveLength(12);
    expect(sum(m)).toBe(100_000);
    expect(Math.max(...m) - Math.min(...m)).toBe(1);
    expect(sum(spreadYear(-1))).toBe(-1);
    expect(spreadYear(0)).toEqual(months({}));
  });
  it('follows last year, or is even when last year says nothing about proportions', () => {
    expect(spreadYear(9_000, months({ 3: 100, 6: 200 }))).toEqual(months({ 3: 3_000, 6: 6_000 }));
    expect(spreadYear(9_000, months({ 3: -100, 6: -200 }))).toEqual(months({ 3: 3_000, 6: 6_000 }));
    expect(spreadYear(1_200, months({ 3: 100, 6: -50 }))).toEqual(spreadYear(1_200));
    expect(spreadYear(1_200, months({}))).toEqual(spreadYear(1_200));
  });
});

it('changes last year by a percentage, to the cent', () => {
  expect(changedBy(months({ 1: 1_005, 2: -1_005 }), 1_000)).toEqual(months({ 1: 1_106, 2: -1_106 }));
  expect(changedBy(months({ 1: 1_005 }), 0)).toEqual(months({ 1: 1_005 }));
  expect(changedBy(months({ 1: 1_005 }), -10_000)).toEqual(months({}));
});

it('knows the last day of February', () => {
  expect(monthPeriod(2024, 2)).toEqual({ from: '2024-02-01', to: '2024-02-29' });
  expect(monthPeriod(2025, 2)).toEqual({ from: '2025-02-01', to: '2025-02-28' });
});

describe('actualMonths', () => {
  it('reads profit and loss per month: positive, without the closing of the year and the tax', () => {
    const lines = [line('r', '2025-01-31', -500), line('r', '2025-02-01', -700), line('c', '2025-02-28', 40), line('t', '2025-02-01', 9), line('b', '2025-02-01', 700), line('r', '2025-12-31', 1_200, { fiscalYearClosingId: 'x' }), line('r', '2024-12-31', -1)];
    expect([...actualMonths(ACCOUNTS, lines, 2025)]).toEqual([['r', months({ 1: 500, 2: 700 })], ['c', months({ 2: 40 })]]);
  });
});

describe('budgetReport', () => {
  const report = budgetReport(ACCOUNTS, new Map([['r', months({ 1: 1_000, 2: 1_000, 3: 1_000 })], ['d', months({})]]), new Map([['r', months({ 1: 900, 2: 1_300, 3: 5_000 })], ['c', months({ 3: 70 })]]), new Map([['c', months({ 12: 60 })]]), 2);
  it('compares only the chosen months, and shows accounts without a budget too', () => {
    expect(report.revenue).toEqual([{ accountId: 'r', code: '700000', name: 'Omzet', monthCents: months({ 1: 1_000, 2: 1_000, 3: 1_000 }), yearCents: 3_000, budgetCents: 2_000, actualCents: 2_200, differenceCents: 200, lastYearCents: 0 }]);
    expect(report.expenses).toMatchObject([{ code: '610000', monthCents: months({}), yearCents: 0 }, { code: '612300', monthCents: null, budgetCents: 0, actualCents: 0, lastYearCents: 60 }]);
  });
  it('has totals, with the result as revenue minus costs', () => {
    expect(report.resultTotals).toEqual({ yearCents: 3_000, budgetCents: 2_000, actualCents: 2_200, differenceCents: 200, lastYearCents: -60 });
  });
});
