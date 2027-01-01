import { describe, expect, it } from 'vitest';
import { type ReportLine, balanceSheet, ledgerStatement, profitAndLoss } from './reports';

// An opening balance entry (XAF import, B33-B37) is dated on the first day of the imported year. On a
// ledger card and in the trial balance for a period starting that day it is the opening balance, as in
// the kolommenbalans of the previous package (Moneybird), not a movement of the period (B56).
const line = (entryNo: number, date: string, amountCents: number, sourceType: string): ReportLine => ({
  entryId: `e${entryNo}`,
  entryNo,
  date,
  vatDate: date,
  sourceType,
  entryDescription: 'x',
  lineNo: 1,
  accountId: 'A',
  amountCents,
});

describe('ledgerStatement with an opening balance entry', () => {
  const lines = [line(1, '2025-01-01', 65000, 'opening_balance'), line(2, '2025-01-01', 10000, 'ledger_import'), line(3, '2025-03-01', -5000, 'ledger_import')];

  it('counts the opening balance entry on the period start as opening balance, not as debit', () => {
    const s = ledgerStatement({ id: 'A', type: 'asset' }, lines, { from: '2025-01-01', to: '2025-12-31' }, 'as_booked');
    expect(s).toMatchObject({ openingBalanceCents: 65000, debitCents: 10000, creditCents: 5000, closingBalanceCents: 70000 });
    expect(s.lines.map((l) => l.entryNo)).toEqual([2, 3]);
    expect(s.lines[0]!.balanceCents).toBe(75000);
  });

  it('keeps it a movement in a period that starts earlier', () => {
    const s = ledgerStatement({ id: 'A', type: 'asset' }, lines, { from: '2024-12-01', to: '2025-12-31' }, 'as_booked');
    expect(s).toMatchObject({ openingBalanceCents: 0, debitCents: 75000, creditCents: 5000, closingBalanceCents: 70000 });
  });

  it('keeps an ordinary entry on the period start a movement', () => {
    const s = ledgerStatement({ id: 'A', type: 'asset' }, [line(1, '2025-01-01', 700, 'manual')], { from: '2025-01-01', to: '2025-12-31' }, 'as_booked');
    expect(s).toMatchObject({ openingBalanceCents: 0, debitCents: 700 });
  });
});

describe('an opening balance on revenue and expense accounts (B79)', () => {
  const accounts = [{ id: 'A', code: '8000', name: 'Omzet', type: 'revenue' as const }, { id: 'B', code: '1100', name: 'Debiteuren', type: 'asset' as const }];
  const entry = (entryNo: number, date: string, amountCents: number, sourceType: string) => [line(entryNo, date, -amountCents, sourceType), { ...line(entryNo, date, amountCents, sourceType), accountId: 'B', lineNo: 2 }];
  const year = { from: '2025-01-01', to: '2025-12-31' };

  it('on 1 January it is result of earlier years, on the balance sheet and not in the profit of the year', () => {
    const lines = [...entry(1, '2025-01-01', 80000, 'opening_balance'), ...entry(2, '2025-03-01', 50000, 'ledger_import')];
    expect(profitAndLoss(accounts, lines, year).resultCents).toBe(50000);
    expect(balanceSheet(accounts, lines, '2025-12-31')).toMatchObject({ resultCents: 130000, currentYearResultCents: 50000, priorYearsResultCents: 80000, balanced: true });
  });

  it('during the year it is result of that same year', () => {
    const lines = entry(1, '2025-07-01', 80000, 'opening_balance');
    expect(profitAndLoss(accounts, lines, year).resultCents).toBe(80000);
    expect(balanceSheet(accounts, lines, '2025-12-31')).toMatchObject({ currentYearResultCents: 80000, priorYearsResultCents: 0 });
  });

  it('closing the year also clears it, and reopening the year brings both parts back', () => {
    const lines = [...entry(1, '2025-01-01', 80000, 'opening_balance'), ...entry(2, '2025-03-01', 50000, 'ledger_import')];
    const close = (entryNo: number, amountCents: number) => [
      { ...line(entryNo, '2025-12-31', amountCents, 'year_close'), fiscalYearClosingId: 'closing2025' },
      { ...line(entryNo, '2025-12-31', -amountCents, 'year_close'), accountId: 'C', lineNo: 2, fiscalYearClosingId: 'closing2025' },
    ];
    const withEquity = [...accounts, { id: 'C', code: '0500', name: 'Eigen vermogen', type: 'equity' as const }];
    const closed = [...lines, ...close(3, 130000)];
    expect(profitAndLoss(withEquity, closed, year).resultCents).toBe(50000);
    expect(balanceSheet(withEquity, closed, '2025-12-31')).toMatchObject({ equityCents: 130000, resultCents: 0, currentYearResultCents: 0, priorYearsResultCents: 0, balanced: true });
    expect(balanceSheet(withEquity, closed, '2025-12-30')).toMatchObject({ currentYearResultCents: 50000, priorYearsResultCents: 80000 });
    expect(balanceSheet(withEquity, closed, '2026-01-01')).toMatchObject({ resultCents: 0, currentYearResultCents: 0, priorYearsResultCents: 0 });
    expect(balanceSheet(withEquity, [...closed, ...close(4, -130000)], '2025-12-31')).toMatchObject({ equityCents: 0, currentYearResultCents: 50000, priorYearsResultCents: 80000, balanced: true });
  });
});
