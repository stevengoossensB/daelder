import { describe, expect, it } from 'vitest';
import balans from '../../tests/fixtures/verwacht/balans.json';
import btwOverzicht from '../../tests/fixtures/verwacht/btw-overzicht.json';
import winstEnVerlies from '../../tests/fixtures/verwacht/winst-en-verlies.json';
import {
  type ReportAccount,
  type ReportLine,
  balanceSheet,
  daysOverdue,
  drillDown,
  ledgerStatement,
  openItems,
  periodStatus,
  profitAndLoss,
  resolvePeriod,
  vatPeriodRange,
  vatReport,
  yearPeriod,
} from './reports';
import { STANDARD_CHART } from './seed-data';
import { buildTestAdministrationEntries } from './test-administration';
import { vatPeriodsOfYear } from './periods';
import { GRIDS } from './vat-report';

// Accounts by code: the account id is its code, so expectations stay readable.
const ACCOUNTS: ReportAccount[] = STANDARD_CHART.map((a) => ({ id: a.code, code: a.code, name: a.name, type: a.type, systemRole: a.systemRole }));

let seq = 0;
/** A journal line with defaults; positive is debit. */
function line(accountId: string, amountCents: number, over: Partial<ReportLine> = {}): ReportLine {
  seq += 1;
  return {
    entryId: over.entryId ?? `e${seq}`,
    entryNo: over.entryNo ?? seq,
    date: over.date ?? '2026-02-01',
    vatDate: over.vatDate ?? over.date ?? '2026-02-01',
    sourceType: over.sourceType ?? 'manual',
    fiscalYearClosingId: over.fiscalYearClosingId ?? null,
    entryDescription: over.entryDescription ?? 'Boeking',
    lineNo: over.lineNo ?? 1,
    accountId,
    accountCode: accountId,
    amountCents,
    description: over.description ?? null,
    vatCodeId: over.vatCodeId ?? null,
    vatRubric: over.vatRubric ?? null,
    vatComponent: over.vatComponent ?? null,
    contactId: over.contactId ?? null,
    salesInvoiceId: over.salesInvoiceId ?? null,
    purchaseDocumentId: over.purchaseDocumentId ?? null,
  };
}

/** A balanced entry: pairs of [account, amount], same date and entry. */
function entry(date: string, pairs: [string, number, Partial<ReportLine>?][], over: Partial<ReportLine> = {}): ReportLine[] {
  seq += 1;
  const id = `entry${seq}`;
  const no = seq;
  return pairs.map(([acc, amt, o], i) => line(acc, amt, { date, entryId: id, entryNo: no, lineNo: i + 1, ...over, ...o }));
}

/** The fixed test administration as report lines (tests/fixtures/verwacht is calculated by hand from it). */
const TEST_LINES: ReportLine[] = buildTestAdministrationEntries((code) => code).flatMap(({ document, lines }, i) =>
  lines.map((l, j) =>
    line(l.accountId, l.amountCents, {
      entryId: document.ref,
      entryNo: i + 1,
      lineNo: j + 1,
      date: document.date,
      vatDate: document.date,
      entryDescription: document.description,
      vatRubric: l.vatRubric ?? null,
      vatComponent: l.vatComponent ?? null,
      vatCodeId: l.vatCode ?? null,
    }),
  ),
);

const toRecord = (rows: { code: string; amountCents: number }[]) => Object.fromEntries(rows.map((r) => [r.code, r.amountCents]));

describe('periods', () => {
  it('a VAT period is a quarter or a month', () => {
    expect(vatPeriodRange('quarter', 2026, 2)).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(vatPeriodRange('month', 2028, 2)).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('a year is 1 January to 31 December', () => {
    expect(yearPeriod(2024)).toEqual({ from: '2024-01-01', to: '2024-12-31' });
  });

  it.each([
    ['from and to', { from: '2026-02-01', to: '2026-02-28' }, { from: '2026-02-01', to: '2026-02-28' }],
    ['a quarter', { year: 2026, quarter: 2 }, { from: '2026-04-01', to: '2026-06-30' }],
    ['a month', { year: 2026, month: 2 }, { from: '2026-02-01', to: '2026-02-28' }],
    ['a whole year', { year: 2025 }, { from: '2025-01-01', to: '2025-12-31' }],
  ] as const)('resolvePeriod: %s', (_n, input, expected) => {
    expect(resolvePeriod(input)).toEqual(expected);
  });

  it.each([
    ['to before from', { from: '2026-03-01', to: '2026-02-01' }],
    ['an impossible date', { from: '2026-02-30', to: '2026-03-01' }],
    ['only from', { from: '2026-02-01' }],
    ['a quarter without a year', { quarter: 1 }],
    ['a quarter and a month', { year: 2026, quarter: 1, month: 2 }],
    ['both forms', { from: '2026-01-01', to: '2026-03-31', year: 2026 }],
    ['nothing', {}],
  ] as const)('resolvePeriod refuses %s', (_n, input) => {
    expect(() => resolvePeriod(input)).toThrow();
  });

  it.each([
    [null, '2026-03-01', 0],
    ['2026-03-01', '2026-03-01', 0],
    ['2026-03-01', '2026-02-20', 0],
    ['2026-02-27', '2026-03-01', 2],
    ['2025-12-31', '2026-12-31', 365],
  ] as const)('days overdue of due date %s on %s is %i', (due, asOf, days) => {
    expect(daysOverdue(due, asOf)).toBe(days);
  });
});

describe('profit and loss', () => {
  it('revenue is reported positive, expenses positive, result is revenue minus expenses', () => {
    const lines = [
      ...entry('2026-01-10', [['400000', 12100], ['700000', -10000], ['451000', -2100]]),
      ...entry('2026-01-11', [['612300', 5000], ['411000', 1050], ['440000', -6050]]),
    ];
    const pl = profitAndLoss(ACCOUNTS, lines, { from: '2026-01-01', to: '2026-03-31' });
    expect(pl.revenue).toEqual([{ accountId: '700000', code: '700000', name: 'Omzet', amountCents: 10000 }]);
    expect(pl.expenses).toEqual([{ accountId: '612300', code: '612300', name: 'Software en abonnementen', amountCents: 5000 }]);
    expect(pl).toMatchObject({ revenueTotalCents: 10000, expenseTotalCents: 5000, resultCents: 5000 });
  });

  it.each([
    ['a line before the period', '2025-12-31', 0],
    ['a line on the first day', '2026-01-01', 700],
    ['a line on the last day', '2026-03-31', 700],
    ['a line after the period', '2026-04-01', 0],
  ] as const)('%s', (_n, date, revenue) => {
    const pl = profitAndLoss(ACCOUNTS, entry(date, [['400000', 700], ['743000', -700]]), vatPeriodRange('quarter', 2026, 1));
    expect(pl.revenueTotalCents).toBe(revenue);
  });

  it('a credit note on an expense account lowers the expense; an account netting to zero is left out', () => {
    const lines = [...entry('2026-02-01', [['612300', 8000], ['440000', -8000]]), ...entry('2026-02-02', [['440000', 1000], ['612300', -1000]]), ...entry('2026-02-03', [['657000', 300], ['550000', -300]]), ...entry('2026-02-04', [['550000', 300], ['657000', -300]])];
    const pl = profitAndLoss(ACCOUNTS, lines, vatPeriodRange('quarter', 2026, 1));
    expect(toRecord(pl.expenses)).toEqual({ '612300': 7000 });
  });

  it('the year-end closing entry is not part of the profit and loss', () => {
    const lines = [...entry('2026-12-01', [['400000', 500], ['700000', -500]]), ...entry('2026-12-31', [['700000', 500], ['100000', -500]], { sourceType: 'year_close', fiscalYearClosingId: 'closing2026' })];
    expect(profitAndLoss(ACCOUNTS, lines, yearPeriod(2026)).resultCents).toBe(500);
  });

  it('only the entry of a fiscal year closing is left out, not any entry with source year_close', () => {
    // Imported history (phase 5) may carry source year_close without a closing row: it counts.
    const lines = [...entry('2026-12-01', [['400000', 500], ['700000', -500]]), ...entry('2026-12-31', [['700000', 200], ['100000', -200]], { sourceType: 'year_close' })];
    expect(profitAndLoss(ACCOUNTS, lines, yearPeriod(2026)).resultCents).toBe(300);
  });

  it('a loss is a negative result', () => {
    const pl = profitAndLoss(ACCOUNTS, entry('2026-05-01', [['610000', 2500], ['100100', -2500]]), yearPeriod(2026));
    expect(pl.resultCents).toBe(-2500);
  });

  it('refuses a line on an unknown account', () => {
    expect(() => profitAndLoss(ACCOUNTS, entry('2026-05-01', [['9999', 1], ['550000', -1]]), yearPeriod(2026))).toThrow(/unknown ledger account/i);
  });

  it('the fixed test administration equals winst-en-verlies.json', () => {
    const pl = profitAndLoss(ACCOUNTS, TEST_LINES, vatPeriodRange('quarter', 2026, 1));
    expect({ revenue: toRecord(pl.revenue), expenses: toRecord(pl.expenses), revenueTotalCents: pl.revenueTotalCents, expenseTotalCents: pl.expenseTotalCents, resultCents: pl.resultCents }).toEqual({
      revenue: winstEnVerlies.revenue,
      expenses: winstEnVerlies.expenses,
      revenueTotalCents: winstEnVerlies.revenueTotalCents,
      expenseTotalCents: winstEnVerlies.expenseTotalCents,
      resultCents: winstEnVerlies.resultCents,
    });
  });
});

describe('balance sheet', () => {
  it('assets = liabilities + equity + result of the current year, from lines up to the date', () => {
    const lines = [
      ...entry('2026-01-02', [['550000', 100000], ['100100', -100000]]),
      ...entry('2026-01-10', [['400000', 12100], ['700000', -10000], ['451000', -2100]]),
      ...entry('2026-01-11', [['612300', 5000], ['411000', 1050], ['440000', -6050]]),
      ...entry('2026-02-01', [['550000', 99], ['743000', -99]]),
    ];
    const b = balanceSheet(ACCOUNTS, lines, '2026-01-31');
    expect(toRecord(b.assets)).toEqual({ '550000': 100000, '400000': 12100, '411000': 1050 });
    expect(toRecord(b.liabilities)).toEqual({ '451000': 2100, '440000': 6050 });
    expect(toRecord(b.equity)).toEqual({ '100100': 100000 });
    expect(b.balances).toEqual({ '550000': 100000, '400000': 12100, '411000': 1050, '451000': -2100, '440000': -6050, '100100': -100000 });
    expect(b).toMatchObject({ assetsCents: 113150, liabilitiesCents: 8150, equityCents: 100000, resultCents: 5000, currentYearResultCents: 5000, priorYearsResultCents: 0, liabilitiesAndEquityCents: 113150, balanced: true });
  });

  it('a contra asset (accumulated depreciation) is a negative asset; an overdrawn bank too', () => {
    const lines = [...entry('2026-01-01', [['240100', 120000], ['100100', -120000]]), ...entry('2026-12-31', [['630200', 40000], ['240109', -40000]]), ...entry('2026-12-31', [['619000', 500], ['550000', -500]])];
    const b = balanceSheet(ACCOUNTS, lines, '2026-12-31');
    expect(toRecord(b.assets)).toEqual({ '240100': 120000, '240109': -40000, '550000': -500 });
    expect(b.assetsCents).toBe(79500);
    expect(b.resultCents).toBe(-40500);
    expect(b.balanced).toBe(true);
  });

  it('the result of an earlier year that is not closed is shown apart; after the closing entry it is equity', () => {
    const y2025 = entry('2025-06-01', [['550000', 30000], ['700000', -30000]]);
    const y2026 = entry('2026-02-01', [['550000', 5000], ['700000', -5000]]);
    const open = balanceSheet(ACCOUNTS, [...y2025, ...y2026], '2026-03-31');
    expect(open).toMatchObject({ resultCents: 35000, currentYearResultCents: 5000, priorYearsResultCents: 30000, equityCents: 0, balanced: true });
    const closing = entry('2025-12-31', [['700000', 30000], ['100000', -30000]], { sourceType: 'year_close', fiscalYearClosingId: 'closing2025' });
    const closed = balanceSheet(ACCOUNTS, [...y2025, ...closing, ...y2026], '2026-03-31');
    expect(closed).toMatchObject({ resultCents: 5000, currentYearResultCents: 5000, priorYearsResultCents: 0, equityCents: 30000, balanced: true });
    // On 31-12 itself the closing entry counts: the year's result is in equity.
    expect(balanceSheet(ACCOUNTS, [...y2025, ...closing], '2025-12-31')).toMatchObject({ resultCents: 0, equityCents: 30000 });
    expect(balanceSheet(ACCOUNTS, [...y2025, ...closing], '2025-12-30')).toMatchObject({ resultCents: 30000, equityCents: 0 });
  });

  it('is in balance on every date that has entries (property, on the test administration)', () => {
    for (const date of new Set(TEST_LINES.map((l) => l.date))) {
      const b = balanceSheet(ACCOUNTS, TEST_LINES, date);
      expect(b.balanced, date).toBe(true);
      expect(b.assetsCents, date).toBe(b.liabilitiesCents + b.equityCents + b.resultCents);
    }
  });

  it('flags an unbalanced set of lines instead of hiding it', () => {
    expect(balanceSheet(ACCOUNTS, [line('550000', 100)], '2026-12-31').balanced).toBe(false);
  });

  it('the fixed test administration equals balans.json', () => {
    const b = balanceSheet(ACCOUNTS, TEST_LINES, '2026-03-31');
    expect(b.balances).toEqual(balans.balances);
    expect({ assetsCents: b.assetsCents, liabilitiesCents: b.liabilitiesCents + b.equityCents, resultCents: b.resultCents }).toEqual({
      assetsCents: balans.assetsCents,
      liabilitiesCents: balans.liabilitiesCents,
      resultCents: balans.resultCents,
    });
  });
});

describe('VAT report', () => {
  const q = (n: number) => vatPeriodRange('quarter', 2026, n);

  it('selects lines by VAT date, not by entry date', () => {
    const lines = [
      ...entry('2026-03-30', [['400000', 40000], ['700100', -40000, { vatRubric: '44', vatComponent: 'base', vatCodeId: 'VEUD' }]], { vatDate: '2026-04-02' }),
      ...entry('2026-04-01', [['400000', 12100], ['700000', -10000, { vatRubric: '03', vatComponent: 'base', vatCodeId: 'V21' }], ['451000', -2100, { vatRubric: '54', vatComponent: 'vat', vatCodeId: 'V21' }]], { vatDate: '2026-03-31' }),
    ];
    expect(vatReport(lines, q(1)).grids).toMatchObject({ '03': 10000, '54': 2100, '44': 0 });
    expect(vatReport(lines, q(2)).grids).toMatchObject({ '03': 0, '54': 0, '44': 40000 });
    expect(vatReport(lines, vatPeriodRange('month', 2026, 3)).grids['03']).toBe(10000);
    expect(vatReport(lines, vatPeriodRange('month', 2026, 2)).totalCents).toBe(0);
  });

  it('the fixed test administration equals btw-overzicht.json', () => {
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    const r = vatReport(TEST_LINES, q(1));
    expect({ grids: r.grids, dueCents: r.dueCents, deductibleCents: r.deductibleCents, totalCents: r.totalCents }).toEqual(expected);
  });

  it('the three months of a quarter add up to the quarter, for every grid', () => {
    const quarter = vatReport(TEST_LINES, q(1));
    const months = [1, 2, 3].map((m) => vatReport(TEST_LINES, vatPeriodRange('month', 2026, m)));
    for (const g of GRIDS) expect([g, months.reduce((a, m) => a + m.grids[g], 0)]).toEqual([g, quarter.grids[g]]);
  });

  it('the drill-down of every grid adds up to the grid (property)', () => {
    const r = vatReport(TEST_LINES, q(1));
    for (const grid of GRIDS) expect([grid, drillDown(r, grid).reduce((a, l) => a + l.reportedCents, 0)]).toEqual([grid, r.grids[grid]]);
    expect(r.lines.every((l) => l.vatRubric)).toBe(true);
  });

  it('a credit note in the next quarter is reported in 49 and 64 of that quarter (BE3)', () => {
    const lines = entry('2026-04-10', [['700000', 10000, { vatRubric: '49', vatComponent: 'base', vatCodeId: 'V21' }], ['451000', 2100, { vatRubric: '64', vatComponent: 'vat', vatCodeId: 'V21' }], ['400000', -12100]]);
    expect(vatReport(lines, q(2))).toMatchObject({ grids: { '49': 10000, '64': 2100, '03': 0 }, totalCents: -2100 });
  });
});

describe('open items', () => {
  const sales = (id: string, amount: number, date: string, contactId = 'k1') => entry(date, [['400000', amount, { salesInvoiceId: id, contactId }], ['700000', -amount]]);
  const payment = (id: string, amount: number, date: string) => entry(date, [['550000', amount], ['400000', -amount, { salesInvoiceId: id }]]);
  const purchase = (id: string, amount: number, date: string) => entry(date, [['612300', amount], ['440000', -amount, { purchaseDocumentId: id, contactId: 's1' }]]);
  const pay = (id: string, amount: number, date: string) => entry(date, [['440000', amount, { purchaseDocumentId: id }], ['550000', -amount]]);

  it('per invoice and per purchase document as of a date; payments after the date do not count', () => {
    const lines = [...sales('inv1', 12100, '2026-01-10'), ...payment('inv1', 5000, '2026-01-20'), ...payment('inv1', 7100, '2026-02-20'), ...sales('inv2', 2000, '2026-01-15', 'k2'), ...purchase('pd1', 6050, '2026-01-11'), ...pay('pd1', 6050, '2026-03-01')];
    const jan = openItems(ACCOUNTS, lines, '2026-01-31');
    expect(jan.receivables.items).toEqual([
      { kind: 'sales_invoice', documentId: 'inv1', contactId: 'k1', openCents: 7100, firstDate: '2026-01-10' },
      { kind: 'sales_invoice', documentId: 'inv2', contactId: 'k2', openCents: 2000, firstDate: '2026-01-15' },
    ]);
    expect(jan.payables.items).toEqual([{ kind: 'purchase_document', documentId: 'pd1', contactId: 's1', openCents: 6050, firstDate: '2026-01-11' }]);
    const mar = openItems(ACCOUNTS, lines, '2026-03-31');
    expect(mar.receivables.items.map((i) => i.documentId)).toEqual(['inv2']);
    expect(mar.payables).toEqual({ items: [], unallocatedCents: 0, totalCents: 0 });
  });

  it('a credit note larger than what was open is its own negative open item', () => {
    const lines = [...sales('inv1', 10000, '2026-01-10'), ...entry('2026-01-12', [['700000', 12000], ['400000', -10000, { salesInvoiceId: 'inv1' }], ['400000', -2000, { salesInvoiceId: 'cn1', contactId: 'k1' }]])];
    expect(openItems(ACCOUNTS, lines).receivables).toEqual({ items: [{ kind: 'sales_invoice', documentId: 'cn1', contactId: 'k1', openCents: -2000, firstDate: '2026-01-12' }], unallocatedCents: 0, totalCents: -2000 });
  });

  it('lines on debtors or creditors without a document are unallocated; the total equals the ledger balance', () => {
    const r = openItems(ACCOUNTS, TEST_LINES, '2026-03-31');
    expect(r.receivables).toEqual({ items: [], unallocatedCents: balans.balances['400000'], totalCents: balans.balances['400000'] });
    expect(r.payables).toEqual({ items: [], unallocatedCents: -balans.balances['440000'], totalCents: -balans.balances['440000'] });
  });
});

describe('ledger account statement', () => {
  const lines = [
    ...entry('2025-12-20', [['550000', 50000], ['100100', -50000]]),
    ...entry('2026-01-05', [['657000', 300], ['550000', -300]]),
    ...entry('2026-01-05', [['550000', 12100], ['400000', -12100]]),
    ...entry('2026-02-01', [['550000', 99], ['743000', -99]]),
  ];

  it('opening balance, lines in order with a running balance, totals and closing balance', () => {
    const s = ledgerStatement('550000', lines, { from: '2026-01-01', to: '2026-01-31' });
    expect(s.openingBalanceCents).toBe(50000);
    expect(s.lines.map((l) => [l.date, l.amountCents, l.balanceCents])).toEqual([
      ['2026-01-05', -300, 49700],
      ['2026-01-05', 12100, 61800],
    ]);
    expect(s).toMatchObject({ debitCents: 12100, creditCents: 300, closingBalanceCents: 61800 });
  });

  it('lines of other accounts are ignored', () => {
    expect(ledgerStatement('657000', lines, yearPeriod(2026)).lines.map((l) => l.amountCents)).toEqual([300]);
  });

  it('the closing balances of all ledger accounts add up to 0 (property)', () => {
    for (const period of [vatPeriodRange('quarter', 2026, 1), { from: '2026-01-01', to: '2026-02-15' }, yearPeriod(2025)]) {
      const all = [...lines, ...TEST_LINES];
      const sum = ACCOUNTS.reduce((a, acc) => a + ledgerStatement(acc.id, all, period).closingBalanceCents, 0);
      expect(sum).toBe(0);
    }
  });
});

describe('period status', () => {
  it('per quarter: VAT lock, full lock and VAT return; locks may span several quarters', () => {
    const s = periodStatus(
      2026,
      vatPeriodsOfYear(2026, 'quarter'),
      [
        { kind: 'vat', startDate: '2026-01-01', endDate: '2026-03-31' },
        { kind: 'vat', startDate: '2026-04-01', endDate: '2026-06-30' },
        { kind: 'full', startDate: '2025-01-01', endDate: '2025-12-31' },
      ],
      [{ id: 'r1', periodStart: '2026-01-01', periodEnd: '2026-03-31', payableCents: 19995, filedOn: '2026-04-20' }],
      [{ year: 2025, closedAt: '2026-02-01T10:00:00.000Z' }],
    );
    expect(s.yearClosed).toBeNull();
    expect(s.periods.map((q) => [q.number, q.vatLocked, q.fullLocked, q.vatReturn?.id ?? null, q.returnDueDate])).toEqual([
      [1, true, false, 'r1', '2026-04-27'],
      [2, true, false, null, '2026-07-25'],
      [3, false, false, null, '2026-10-25'],
      [4, false, false, null, '2027-01-25'],
    ]);
    const y2025 = periodStatus(2025, vatPeriodsOfYear(2025, 'quarter'), [{ kind: 'vat', startDate: '2025-01-01', endDate: '2025-12-31' }, { kind: 'full', startDate: '2025-01-01', endDate: '2025-12-31' }], [], [{ year: 2025, closedAt: '2026-02-01T10:00:00.000Z' }]);
    expect(y2025.yearClosed).toEqual({ closedAt: '2026-02-01T10:00:00.000Z' });
    expect(y2025.periods.every((q) => q.vatLocked && q.fullLocked)).toBe(true);
  });

  it('a lock that covers only part of a quarter does not lock the quarter; two adjacent locks do', () => {
    const s = periodStatus(
      2026,
      vatPeriodsOfYear(2026, 'quarter'),
      [
        { kind: 'vat', startDate: '2026-01-01', endDate: '2026-02-28' },
        { kind: 'vat', startDate: '2026-04-01', endDate: '2026-05-15' },
        { kind: 'vat', startDate: '2026-05-16', endDate: '2026-06-30' },
      ],
      [],
      [],
    );
    expect(s.periods.map((q) => q.vatLocked)).toEqual([false, true, false, false]);
  });

  it('per month: twelve periods with their own deadline', () => {
    const s = periodStatus(2026, vatPeriodsOfYear(2026, 'month'), [{ kind: 'vat', startDate: '2026-05-01', endDate: '2026-05-31' }], [], []);
    expect(s.periods).toHaveLength(12);
    expect(s.periods.filter((p) => p.vatLocked).map((p) => p.number)).toEqual([5]);
    // 20 June 2026 is a Saturday: the deadline moves to Monday (BE5).
    expect(s.periods[4]?.returnDueDate).toBe('2026-06-22');
  });
});
