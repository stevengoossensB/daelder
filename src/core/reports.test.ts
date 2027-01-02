import { describe, expect, it } from 'vitest';
import balans from '../../tests/fixtures/verwacht/balans.json';
import btwOverzicht from '../../tests/fixtures/verwacht/btw-overzicht.json';
import winstEnVerlies from '../../tests/fixtures/verwacht/winst-en-verlies.json';
import {
  type Period,
  type ReportAccount,
  type ReportLine,
  balanceSheet,
  daysOverdue,
  drillDown,
  icpList,
  ledgerStatement,
  openItems,
  periodStatus,
  profitAndLoss,
  resultAllocation,
  quarterOf,
  quarterPeriod,
  resolvePeriod,
  vatCounting,
  vatReport,
  vatReturnDueDate,
  yearPeriod,
} from './reports';
import { STANDARD_CHART } from './seed-data';
import { buildTestAdministrationEntries } from './test-administration';
import { RUBRICS } from './vat';
import { reportedCents } from './vat-report';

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
  it.each([
    ['2026-01-01', 2026, 1],
    ['2026-03-31', 2026, 1],
    ['2026-04-01', 2026, 2],
    ['2026-09-30', 2026, 3],
    ['2026-12-31', 2026, 4],
  ] as const)('%s is in %i Q%i', (date, year, quarter) => {
    expect(quarterOf(date)).toEqual({ year, quarter });
  });

  it.each([
    [2026, 1, '2026-01-01', '2026-03-31', '2026-04-30'],
    [2026, 2, '2026-04-01', '2026-06-30', '2026-07-31'],
    [2026, 3, '2026-07-01', '2026-09-30', '2026-10-31'],
    [2026, 4, '2026-10-01', '2026-12-31', '2027-01-31'],
  ] as const)('%i Q%i runs %s to %s and the return is due %s (O9)', (year, quarter, from, to, due) => {
    expect(quarterPeriod(year, quarter)).toEqual({ from, to });
    expect(vatReturnDueDate(year, quarter)).toBe(due);
  });

  it('a year is 1 January to 31 December', () => {
    expect(yearPeriod(2024)).toEqual({ from: '2024-01-01', to: '2024-12-31' });
  });

  it.each([
    ['from and to', { from: '2026-02-01', to: '2026-02-28' }, { from: '2026-02-01', to: '2026-02-28' }],
    ['a quarter', { year: 2026, quarter: 2 }, { from: '2026-04-01', to: '2026-06-30' }],
    ['a whole year', { year: 2025 }, { from: '2025-01-01', to: '2025-12-31' }],
  ] as const)('resolvePeriod: %s', (_n, input, expected) => {
    expect(resolvePeriod(input)).toEqual(expected);
  });

  it.each([
    ['to before from', { from: '2026-03-01', to: '2026-02-01' }],
    ['an impossible date', { from: '2026-02-30', to: '2026-03-01' }],
    ['only from', { from: '2026-02-01' }],
    ['a quarter without a year', { quarter: 1 }],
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
      ...entry('2026-01-10', [['1100', 12100], ['8000', -10000], ['1500', -2100]]),
      ...entry('2026-01-11', [['4210', 5000], ['1400', 1050], ['1600', -6050]]),
    ];
    const pl = profitAndLoss(ACCOUNTS, lines, { from: '2026-01-01', to: '2026-03-31' });
    expect(pl.revenue).toEqual([{ accountId: '8000', code: '8000', name: 'Omzet', amountCents: 10000 }]);
    expect(pl.expenses).toEqual([{ accountId: '4210', code: '4210', name: 'Software en abonnementen', amountCents: 5000 }]);
    expect(pl).toMatchObject({ revenueTotalCents: 10000, expenseTotalCents: 5000, resultCents: 5000 });
  });

  it.each([
    ['a line before the period', '2025-12-31', 0],
    ['a line on the first day', '2026-01-01', 700],
    ['a line on the last day', '2026-03-31', 700],
    ['a line after the period', '2026-04-01', 0],
  ] as const)('%s', (_n, date, revenue) => {
    const pl = profitAndLoss(ACCOUNTS, entry(date, [['1100', 700], ['8900', -700]]), quarterPeriod(2026, 1));
    expect(pl.revenueTotalCents).toBe(revenue);
  });

  it('a credit note on an expense account lowers the expense; an account netting to zero is left out', () => {
    const lines = [...entry('2026-02-01', [['4210', 8000], ['1600', -8000]]), ...entry('2026-02-02', [['1600', 1000], ['4210', -1000]]), ...entry('2026-02-03', [['4520', 300], ['1000', -300]]), ...entry('2026-02-04', [['1000', 300], ['4520', -300]])];
    const pl = profitAndLoss(ACCOUNTS, lines, quarterPeriod(2026, 1));
    expect(toRecord(pl.expenses)).toEqual({ '4210': 7000 });
  });

  it('the year-end closing entry is not part of the profit and loss', () => {
    const lines = [...entry('2026-12-01', [['1100', 500], ['8000', -500]]), ...entry('2026-12-31', [['8000', 500], ['0500', -500]], { sourceType: 'year_close', fiscalYearClosingId: 'closing2026' })];
    expect(profitAndLoss(ACCOUNTS, lines, yearPeriod(2026)).resultCents).toBe(500);
  });

  it('only the entry of a fiscal year closing is left out, not any entry with source year_close', () => {
    // Imported history (phase 5) may carry source year_close without a closing row: it counts.
    const lines = [...entry('2026-12-01', [['1100', 500], ['8000', -500]]), ...entry('2026-12-31', [['8000', 200], ['0500', -200]], { sourceType: 'year_close' })];
    expect(profitAndLoss(ACCOUNTS, lines, yearPeriod(2026)).resultCents).toBe(300);
  });

  it('a loss is a negative result', () => {
    const pl = profitAndLoss(ACCOUNTS, entry('2026-05-01', [['4100', 2500], ['0510', -2500]]), yearPeriod(2026));
    expect(pl.resultCents).toBe(-2500);
  });

  it('refuses a line on an unknown account', () => {
    expect(() => profitAndLoss(ACCOUNTS, entry('2026-05-01', [['9999', 1], ['1000', -1]]), yearPeriod(2026))).toThrow(/unknown ledger account/i);
  });

  it('the fixed test administration equals winst-en-verlies.json', () => {
    const pl = profitAndLoss(ACCOUNTS, TEST_LINES, quarterPeriod(2026, 1));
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
      ...entry('2026-01-02', [['1000', 100000], ['0510', -100000]]),
      ...entry('2026-01-10', [['1100', 12100], ['8000', -10000], ['1500', -2100]]),
      ...entry('2026-01-11', [['4210', 5000], ['1400', 1050], ['1600', -6050]]),
      ...entry('2026-02-01', [['1000', 99], ['8900', -99]]),
    ];
    const b = balanceSheet(ACCOUNTS, lines, '2026-01-31');
    expect(toRecord(b.assets)).toEqual({ '1000': 100000, '1100': 12100, '1400': 1050 });
    expect(toRecord(b.liabilities)).toEqual({ '1500': 2100, '1600': 6050 });
    expect(toRecord(b.equity)).toEqual({ '0510': 100000 });
    expect(b.balances).toEqual({ '1000': 100000, '1100': 12100, '1400': 1050, '1500': -2100, '1600': -6050, '0510': -100000 });
    expect(b).toMatchObject({ assetsCents: 113150, liabilitiesCents: 8150, equityCents: 100000, resultCents: 5000, currentYearResultCents: 5000, priorYearsResultCents: 0, liabilitiesAndEquityCents: 113150, balanced: true });
  });

  it('a contra asset (accumulated depreciation) is a negative asset; an overdrawn bank too', () => {
    const lines = [...entry('2026-01-01', [['0100', 120000], ['0510', -120000]]), ...entry('2026-12-31', [['4800', 40000], ['0110', -40000]]), ...entry('2026-12-31', [['4900', 500], ['1000', -500]])];
    const b = balanceSheet(ACCOUNTS, lines, '2026-12-31');
    expect(toRecord(b.assets)).toEqual({ '0100': 120000, '0110': -40000, '1000': -500 });
    expect(b.assetsCents).toBe(79500);
    expect(b.resultCents).toBe(-40500);
    expect(b.balanced).toBe(true);
  });

  it('the result of an earlier year that is not closed is shown apart; after the closing entry it is equity', () => {
    const y2025 = entry('2025-06-01', [['1000', 30000], ['8000', -30000]]);
    const y2026 = entry('2026-02-01', [['1000', 5000], ['8000', -5000]]);
    const open = balanceSheet(ACCOUNTS, [...y2025, ...y2026], '2026-03-31');
    expect(open).toMatchObject({ resultCents: 35000, currentYearResultCents: 5000, priorYearsResultCents: 30000, equityCents: 0, balanced: true });
    const closing = entry('2025-12-31', [['8000', 30000], ['0500', -30000]], { sourceType: 'year_close', fiscalYearClosingId: 'closing2025' });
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
    expect(balanceSheet(ACCOUNTS, [line('1000', 100)], '2026-12-31').balanced).toBe(false);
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
  it('selects lines by VAT date, not by entry date', () => {
    const lines = [
      ...entry('2026-03-30', [['1100', 40000], ['8100', -40000, { vatRubric: '3b', vatComponent: 'base', vatCodeId: 'VEUD' }]], { vatDate: '2026-04-02' }),
      ...entry('2026-04-01', [['1100', 12100], ['8000', -10000, { vatRubric: '1a', vatComponent: 'base', vatCodeId: 'V21' }], ['1500', -2100, { vatRubric: '1a', vatComponent: 'vat', vatCodeId: 'V21' }]], { vatDate: '2026-03-31' }),
    ];
    const q1 = vatReport(lines, quarterPeriod(2026, 1));
    expect(q1.rubrics['1a']).toEqual({ baseCents: 10000, vatCents: 2100 });
    expect(q1.rubrics['3b']).toEqual({ baseCents: 0, vatCents: 0 });
    expect(vatReport(lines, quarterPeriod(2026, 2)).rubrics['3b']).toEqual({ baseCents: 40000, vatCents: 0 });
  });

  it('the fixed test administration equals btw-overzicht.json', () => {
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    const r = vatReport(TEST_LINES, quarterPeriod(2026, 1));
    expect({ rubrics: r.rubrics, due5aCents: r.due5aCents, input5bCents: r.input5bCents, totalCents: r.totalCents }).toEqual(expected);
  });

  it('the drill-down of every rubric and component adds up to the rubric amount (property)', () => {
    const r = vatReport(TEST_LINES, quarterPeriod(2026, 1));
    for (const rubric of RUBRICS) {
      const base = drillDown(r, rubric, 'base').reduce((a, l) => a + l.reportedCents, 0);
      const vat = drillDown(r, rubric, 'vat').reduce((a, l) => a + l.reportedCents, 0);
      expect([rubric, base, vat]).toEqual([rubric, r.rubrics[rubric].baseCents, r.rubrics[rubric].vatCents]);
      expect(drillDown(r, rubric).length).toBe(drillDown(r, rubric, 'base').length + drillDown(r, rubric, 'vat').length);
    }
    // Lines without a rubric are not in any drill-down.
    expect(r.lines.every((l) => l.vatRubric)).toBe(true);
  });

  it.each([
    ['sales base', { vatRubric: '1a', vatComponent: 'base', amountCents: -10000 }, 10000],
    ['sales VAT', { vatRubric: '1a', vatComponent: 'vat', amountCents: -2100 }, 2100],
    ['credit note base', { vatRubric: '1a', vatComponent: 'base', amountCents: 10000 }, -10000],
    ['reverse charge base (debit)', { vatRubric: '4b', vatComponent: 'base', amountCents: 8000 }, 8000],
    ['reverse charge VAT (credit)', { vatRubric: '4b', vatComponent: 'vat', amountCents: -1680 }, 1680],
    ['input VAT', { vatRubric: '5b', vatComponent: 'vat', amountCents: 1680 }, 1680],
    ['no rubric', { vatRubric: null, vatComponent: null, amountCents: 5 }, 0],
  ] as const)('reportedCents: %s', (_n, l, expected) => {
    expect(reportedCents(l)).toBe(expected);
  });

  it('a credit note in the next quarter is negative in that quarter (O4)', () => {
    const lines = entry('2026-04-10', [['8000', 10000, { vatRubric: '1a', vatComponent: 'base', vatCodeId: 'V21' }], ['1500', 2100, { vatRubric: '1a', vatComponent: 'vat', vatCodeId: 'V21' }], ['1100', -12100]]);
    expect(vatReport(lines, quarterPeriod(2026, 2))).toMatchObject({ rubrics: { '1a': { baseCents: -10000, vatCents: -2100 } }, totalCents: -2100 });
  });
});

describe('corrections on a closed quarter in the VAT report (B256)', () => {
  const [Q1, Q3, Q4] = [1, 3, 4].map((q) => quarterPeriod(2026, q)) as [Period, Period, Period];
  const over = (kind: 'return' | 'supplement', p: Period) => ({ kind, periodStart: p.from, periodEnd: p.to });
  const onQ1 = (declaredIn: ReturnType<typeof over> | null) => ({ periodStart: Q1.from, declaredIn });

  it.each([
    ['an ordinary entry', '2026-08-10', null, { as: 'entry' }],
    ['a correction in no return yet', '2026-08-10', onQ1(null), { as: 'open' }],
    ['a correction in a supplement', '2026-08-10', onQ1(over('supplement', Q1)), { as: 'supplement' }],
    ['along in the return of its own VAT date', '2026-08-10', onQ1(over('return', Q3)), { as: 'along', on: '2026-08-10', corrects: Q1.from }],
    ['on the last day of that quarter', '2026-09-30', onQ1(over('return', Q3)), { as: 'along', on: '2026-09-30', corrects: Q1.from }],
    ['along in a later return', '2026-08-10', onQ1(over('return', Q4)), { as: 'along', on: '2026-10-01', corrects: Q1.from }],
    ['along in an earlier return', '2026-10-05', onQ1(over('return', Q3)), { as: 'along', on: '2026-07-01', corrects: Q1.from }],
  ] as const)('%s', (_n, vatDate, correction, expected) => {
    expect(vatCounting(vatDate, correction)).toEqual(expected);
  });

  /** EUR 100 with 21% VAT and a service of EUR 50 to an EU customer. */
  const booking = (vatDate: string, declaredIn?: ReturnType<typeof over> | null) =>
    entry(vatDate, [['1100', 17100], ['8000', -10000, { vatRubric: '1a', vatComponent: 'base' }], ['1500', -2100, { vatRubric: '1a', vatComponent: 'vat' }], ['8100', -5000, { vatRubric: '3b', vatComponent: 'base' }]]).map((l) => ({
      ...l,
      vatCounting: vatCounting(vatDate, declaredIn === undefined ? null : onQ1(declaredIn)),
    }));
  const figures = (r: ReturnType<typeof vatReport>) => [r.rubrics['1a'].vatCents, r.rubrics['3b'].baseCents, r.own.totalCents, r.corrections.totalCents, r.totalCents];

  it('counts what went along in the quarter of that return, as its own part and without 3b (B253)', () => {
    const own = booking('2026-08-01');
    const along = booking('2026-08-10', over('return', Q3));
    const later = booking('2026-08-11', over('return', Q4));
    const lines = [...own, ...along, ...later];
    const q3 = vatReport(lines, Q3);
    expect(figures(q3)).toEqual([4200, 5000, 2100, 2100, 4200]);
    expect(q3.correctionEntryIds).toEqual([along[0]!.entryId]);
    expect(figures(vatReport(lines, Q4))).toEqual([2100, 0, 0, 2100, 2100]);
    expect(figures(vatReport(lines, Q1))).toEqual([0, 0, 0, 0, 0]);
    // Every range counts it once: the month of its VAT date, the first month of a later return, the year.
    const month = (from: string, to: string) => vatReport(lines, { from: `2026-${from}`, to: `2026-${to}` }).totalCents;
    expect([month('07-01', '07-31'), month('08-01', '08-31'), month('09-01', '09-30'), month('10-01', '10-31'), month('11-01', '12-31')]).toEqual([0, 4200, 0, 2100, 0]);
    expect(figures(vatReport(lines, yearPeriod(2026)))).toEqual([6300, 5000, 2100, 4200, 6300]);
  });

  it('leaves out what is open or in a supplement', () => {
    const lines = [...booking('2026-08-01'), ...booking('2026-08-10', null), ...booking('2026-08-11', over('supplement', Q1))];
    for (const p of [Q3, yearPeriod(2026)]) expect(figures(vatReport(lines, p))).toEqual([2100, 5000, 2100, 0, 2100]);
    expect(vatReport(lines, Q3).correctionEntryIds).toEqual([]);
  });

  it('the drill-down adds up to the rubric, in the order in which the lines count', () => {
    const lines = [...booking('2026-10-02'), ...booking('2026-08-10', over('return', Q4))];
    const r = vatReport(lines, Q4);
    expect(drillDown(r, '1a', 'vat').map((l) => [l.vatDate, l.countsOn, l.reportedCents])).toEqual([['2026-08-10', '2026-10-01', 2100], ['2026-10-02', '2026-10-02', 2100]]);
    expect(drillDown(r, '3b').map((l) => l.reportedCents)).toEqual([5000]);
  });

  it('a correction with only 3b that went along adds nothing, and is still named', () => {
    const only3b = booking('2026-08-10', over('return', Q3)).filter((l) => l.vatRubric === '3b');
    const r = vatReport(only3b, Q3);
    expect(figures(r)).toEqual([0, 0, 0, 0, 0]);
    expect(r.lines).toEqual([]);
    expect(r.correctionEntryIds).toEqual([only3b[0]!.entryId]);
  });
});

describe('imported lines in the VAT report', () => {
  const Q4 = quarterPeriod(2025, 4);
  const sale = (vatDate: string, cents: number, extra: { imported?: boolean; vatCounting?: ReturnType<typeof vatCounting> } = {}) =>
    entry(vatDate, [['1100', cents + Math.round(cents * 0.21)], ['8000', -cents, { vatRubric: '1a', vatComponent: 'base' }], ['1500', -Math.round(cents * 0.21), { vatRubric: '1a', vatComponent: 'vat' }]]).map((l) => ({ ...l, ...extra }));
  const along = vatCounting('2025-12-20', { periodStart: '2025-07-01', declaredIn: { kind: 'return', periodStart: Q4.from, periodEnd: Q4.to } });
  const file = [...sale('2025-10-10', 10000, { imported: true }), ...sale('2025-11-10', 20000, { imported: true })];
  const own = sale('2025-12-10', 40000, { imported: false });
  const corrections = sale('2025-12-20', 1000, { imported: false, vatCounting: along });

  it.each([
    ['a quarter that was imported', file, [0, 0, 6300]],
    ['a quarter of which the first part was imported', [...file, ...own, ...corrections], [8400, 210, 6300]],
    ['a quarter without an import', [...own, ...corrections], [8400, 210, 0]],
  ] as const)('%s: own, corrections and imported add up to the total of every rubric', (_n, lines, expected) => {
    const r = vatReport(lines, Q4);
    expect([r.own.totalCents, r.corrections.totalCents, r.imported.totalCents]).toEqual(expected);
    for (const rubric of RUBRICS) {
      for (const c of ['baseCents', 'vatCents'] as const) expect(r.own.rubrics[rubric][c] + r.corrections.rubrics[rubric][c] + r.imported.rubrics[rubric][c]).toBe(r.rubrics[rubric][c]);
    }
    expect(r.own.totalCents + r.corrections.totalCents + r.imported.totalCents).toBe(r.totalCents);
  });

  it('an imported line is never a correction that went along, so the three parts exclude each other', () => {
    const both = sale('2025-10-10', 10000, { imported: true, vatCounting: along });
    const r = vatReport([...both, ...own], Q4);
    expect([r.own.totalCents, r.corrections.totalCents, r.imported.totalCents, r.declared.totalCents, r.totalCents]).toEqual([8400, 0, 2100, 8400, 10500]);
    expect(r.correctionEntryIds).toEqual([]);
    expect(r.lines.filter((l) => l.imported).map((l) => l.countsOn)).toEqual(['2025-10-10', '2025-10-10']);
  });

  it('what Daelder declares is the own part and the corrections', () => {
    const r = vatReport([...file, ...own, ...corrections], Q4);
    expect(r.declared).toMatchObject({ rubrics: { '1a': { baseCents: 41000, vatCents: 8610 } }, due5aCents: 8610, totalCents: 8610 });
  });
});

describe('ICP list (rubric 3b per customer)', () => {
  const customer = (vatId: string | null, name: string, contactId: string, countryCode = 'DE') => ({ vatId, name, contactId, countryCode });
  const l3b = (amountCents: number, vatDate: string, c: ReturnType<typeof customer> | null) => ({ amountCents, vatDate, vatRubric: '3b' as const, vatComponent: 'base' as const, customer: c });

  it('groups 3b per customer VAT id within the period, normalising the VAT id; totals equal rubric 3b', () => {
    const kunde = customer('DE123456789', 'Kunde GmbH', 'c1');
    const klant = customer('BE0123456789', 'Klant BVBA', 'c2', 'BE');
    const lines = [
      l3b(-40000, '2026-02-02', kunde),
      l3b(-10000, '2026-03-01', { ...kunde, vatId: 'de 123.456.789' }),
      l3b(5000, '2026-03-15', kunde), // credit note
      l3b(-20000, '2026-01-20', klant),
      l3b(-99999, '2026-04-01', klant), // next quarter
      { amountCents: -500, vatDate: '2026-02-01', vatRubric: '1a' as const, vatComponent: 'base' as const, customer: klant },
    ];
    const icp = icpList(lines, quarterPeriod(2026, 1));
    expect(icp.items).toEqual([
      { vatId: 'BE0123456789', countryCode: 'BE', name: 'Klant BVBA', contactId: 'c2', servicesCents: 20000 },
      { vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1', servicesCents: 45000 },
    ]);
    expect(icp).toMatchObject({ totalCents: 65000, missingVatIdCents: 0 });
  });

  it('3b without a known customer VAT id is listed apart and counted as missing', () => {
    const icp = icpList([l3b(-40000, '2026-02-02', null), l3b(-1000, '2026-02-03', customer(null, 'Zonder btw-id', 'c9'))], quarterPeriod(2026, 1));
    expect(icp.items).toEqual([
      { vatId: null, countryCode: null, name: null, contactId: null, servicesCents: 40000 },
      { vatId: null, countryCode: 'DE', name: 'Zonder btw-id', contactId: 'c9', servicesCents: 1000 },
    ]);
    expect(icp).toMatchObject({ totalCents: 41000, missingVatIdCents: 41000 });
  });

  it('Greece uses EL as VAT prefix', () => {
    expect(icpList([l3b(-100, '2026-02-02', customer('EL123456789', 'Pelatis', 'c3', 'GR'))], quarterPeriod(2026, 1)).items[0]?.countryCode).toBe('EL');
  });
});

describe('open items', () => {
  const sales = (id: string, amount: number, date: string, contactId = 'k1') => entry(date, [['1100', amount, { salesInvoiceId: id, contactId }], ['8000', -amount]]);
  const payment = (id: string, amount: number, date: string) => entry(date, [['1000', amount], ['1100', -amount, { salesInvoiceId: id }]]);
  const purchase = (id: string, amount: number, date: string) => entry(date, [['4210', amount], ['1600', -amount, { purchaseDocumentId: id, contactId: 's1' }]]);
  const pay = (id: string, amount: number, date: string) => entry(date, [['1600', amount, { purchaseDocumentId: id }], ['1000', -amount]]);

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
    const lines = [...sales('inv1', 10000, '2026-01-10'), ...entry('2026-01-12', [['8000', 12000], ['1100', -10000, { salesInvoiceId: 'inv1' }], ['1100', -2000, { salesInvoiceId: 'cn1', contactId: 'k1' }]])];
    expect(openItems(ACCOUNTS, lines).receivables).toEqual({ items: [{ kind: 'sales_invoice', documentId: 'cn1', contactId: 'k1', openCents: -2000, firstDate: '2026-01-12' }], unallocatedCents: 0, totalCents: -2000 });
  });

  it('lines on debtors or creditors without a document are unallocated; the total equals the ledger balance', () => {
    const r = openItems(ACCOUNTS, TEST_LINES, '2026-03-31');
    expect(r.receivables).toEqual({ items: [], unallocatedCents: balans.balances['1100'], totalCents: balans.balances['1100'] });
    expect(r.payables).toEqual({ items: [], unallocatedCents: -balans.balances['1600'], totalCents: -balans.balances['1600'] });
  });
});

describe('ledger account statement', () => {
  const lines = [
    ...entry('2025-12-20', [['1000', 50000], ['0510', -50000]]),
    ...entry('2026-01-05', [['4520', 300], ['1000', -300]]),
    ...entry('2026-01-05', [['1000', 12100], ['1100', -12100]]),
    ...entry('2026-02-01', [['1000', 99], ['8900', -99]]),
  ];

  it('opening balance, lines in order with a running balance, totals and closing balance', () => {
    const s = ledgerStatement({ id: '1000', type: 'asset' }, lines, { from: '2026-01-01', to: '2026-01-31' }, 'as_booked');
    expect(s.openingBalanceCents).toBe(50000);
    expect(s.lines.map((l) => [l.date, l.amountCents, l.balanceCents])).toEqual([
      ['2026-01-05', -300, 49700],
      ['2026-01-05', 12100, 61800],
    ]);
    expect(s).toMatchObject({ debitCents: 12100, creditCents: 300, closingBalanceCents: 61800 });
  });

  it('lines of other accounts are ignored', () => {
    expect(ledgerStatement({ id: '4520', type: 'expense' }, lines, yearPeriod(2026), 'as_booked').lines.map((l) => l.amountCents)).toEqual([300]);
  });

  it('the closing balances of all ledger accounts add up to 0 (property)', () => {
    for (const period of [quarterPeriod(2026, 1), { from: '2026-01-01', to: '2026-02-15' }, yearPeriod(2025)]) {
      const all = [...lines, ...TEST_LINES];
      const sum = ACCOUNTS.reduce((a, acc) => a + ledgerStatement(acc, all, period, 'as_booked').closingBalanceCents, 0);
      expect(sum).toBe(0);
    }
  });
});

describe('period status', () => {
  it('per quarter: VAT lock, full lock and VAT return; locks may span several quarters', () => {
    const s = periodStatus(
      2026,
      [
        { kind: 'vat', startDate: '2026-01-01', endDate: '2026-03-31' },
        { kind: 'vat', startDate: '2026-04-01', endDate: '2026-06-30' },
        { kind: 'full', startDate: '2025-01-01', endDate: '2025-12-31' },
      ],
      [{ id: 'r1', periodStart: '2026-01-01', periodEnd: '2026-03-31', payableCents: 19995, filedOn: '2026-04-20' }],
      [{ year: 2025, closedAt: '2026-02-01T10:00:00.000Z' }],
    );
    expect(s.yearClosed).toBeNull();
    expect(s.quarters.map((q) => [q.quarter, q.vatLocked, q.fullLocked, q.vatReturn?.id ?? null, q.returnDueDate])).toEqual([
      [1, true, false, 'r1', '2026-04-30'],
      [2, true, false, null, '2026-07-31'],
      [3, false, false, null, '2026-10-31'],
      [4, false, false, null, '2027-01-31'],
    ]);
    const y2025 = periodStatus(2025, [{ kind: 'vat', startDate: '2025-01-01', endDate: '2025-12-31' }, { kind: 'full', startDate: '2025-01-01', endDate: '2025-12-31' }], [], [{ year: 2025, closedAt: '2026-02-01T10:00:00.000Z' }]);
    expect(y2025.yearClosed).toEqual({ closedAt: '2026-02-01T10:00:00.000Z' });
    expect(y2025.quarters.every((q) => q.vatLocked && q.fullLocked)).toBe(true);
  });

  it('a lock that covers only part of a quarter does not lock the quarter; two adjacent locks do', () => {
    const s = periodStatus(
      2026,
      [
        { kind: 'vat', startDate: '2026-01-01', endDate: '2026-02-28' },
        { kind: 'vat', startDate: '2026-04-01', endDate: '2026-05-15' },
        { kind: 'vat', startDate: '2026-05-16', endDate: '2026-06-30' },
      ],
      [],
      [],
    );
    expect(s.quarters.map((q) => q.vatLocked)).toEqual([false, true, false, false]);
  });

  it('says which quarters were imported, which can be closed, and which the year waits for', () => {
    const status = (to: string) => periodStatus(2025, [], [], [], { imports: [{ from: '2025-01-01', to, format: 'xaf_4_0' }], start: '2025-01-01' });
    const full = status('2025-12-31');
    expect(full.quarters.map((q) => [q.state, q.vatLocked])).toEqual(Array(4).fill(['imported', false]));
    expect(full.quartersToClose).toEqual([]);
    const partial = status('2025-11-30');
    expect(partial.quarters.map((q) => q.state)).toEqual(['imported', 'imported', 'imported', 'open']);
    expect(partial.quartersToClose).toEqual([4]);
  });

  it('a year in which the bookkeeping started halfway waits only for the quarters from the start', () => {
    const s = periodStatus(2026, [{ kind: 'vat', startDate: '2026-04-01', endDate: '2026-06-30' }], [], [], { imports: [], start: '2026-05-15' });
    expect(s.quarters.map((q) => q.state)).toEqual(['before_start', 'closed', 'open', 'open']);
    expect(s.quartersToClose).toEqual([3, 4]);
  });
});

describe('where the result went (B170)', () => {
  const accounts: ReportAccount[] = [
    { id: 'BANK', code: '1000', name: 'Bank', type: 'asset', systemRole: null },
    { id: 'VRIJ', code: '0800', name: 'Vrij vermogen', type: 'equity', systemRole: 'equity' },
    { id: 'RES', code: '0810', name: 'Bestemmingsreserves', type: 'equity', systemRole: null },
    { id: 'BATEN', code: '8210', name: 'Giften', type: 'revenue', systemRole: null },
  ];
  let no = 0;
  const booked = (date: string, sourceType: string, lines: [string, number][], closing: string | null = null): ReportLine[] => {
    const n = ++no;
    return lines.map(([accountId, amountCents], i) => ({ entryId: `a${n}`, entryNo: n, date, vatDate: date, sourceType, fiscalYearClosingId: closing, entryDescription: 'x', lineNo: i + 1, accountId, amountCents }));
  };

  it('takes result of an earlier year apart, and leaves the opening balance out', () => {
    const lines = [
      ...booked('2025-01-01', 'opening_balance', [['BANK', 1000], ['VRIJ', -700], ['BATEN', -300]]),
      ...booked('2025-02-01', 'manual', [['BANK', 500], ['BATEN', -500]]),
      ...booked('2025-12-31', 'manual', [['VRIJ', 200], ['RES', -200]]),
    ];
    expect(resultAllocation(accounts, lines, 2025)).toMatchObject({ pendingCents: 500, earlierYearsCents: 0, directCents: 0 });
    const closed = resultAllocation(accounts, [...lines, ...booked('2025-12-31', 'year_close', [['BATEN', 800], ['VRIJ', -800]], 'c')], 2025);
    expect(closed).toMatchObject({ accounts: [{ code: '0800', amountCents: 600 }, { code: '0810', amountCents: 200 }], pendingCents: 0, earlierYearsCents: 300, directCents: 0 });
  });

  it('knows a closed year from an open one when the closing leaves the equity as it was, and leaves an imported year out', () => {
    const accountsWithCosts: ReportAccount[] = [...accounts, { id: 'LASTEN', code: '4750', name: 'Kosten', type: 'expense', systemRole: null }];
    const lines = [...booked('2024-05-01', 'manual', [['LASTEN', 300], ['BANK', -300]]), ...booked('2025-02-01', 'manual', [['BANK', 300], ['BATEN', -300]])];
    const close: [string, number][] = [['BATEN', 300], ['LASTEN', -300]];
    const closed = [...lines, ...booked('2025-12-31', 'year_close', close, 'c')];
    expect(resultAllocation(accountsWithCosts, lines, 2025)).toMatchObject({ pendingCents: 300, earlierYearsCents: 0 });
    expect(resultAllocation(accountsWithCosts, closed, 2025)).toMatchObject({ accounts: [], pendingCents: 0, earlierYearsCents: -300 });
    const reopened = [...closed, ...booked('2025-12-31', 'year_close', close.map(([a, c]) => [a, -c]), 'c')];
    expect(resultAllocation(accountsWithCosts, reopened, 2025)).toMatchObject({ pendingCents: 300, earlierYearsCents: 0 });
    expect(resultAllocation(accounts, booked('2025-02-01', 'ledger_import', [['BANK', 300], ['BATEN', -300]]), 2025)).toBeUndefined();
  });
});
