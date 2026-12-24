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
  icpList,
  ledgerStatement,
  openItems,
  periodStatus,
  profitAndLoss,
  quarterOf,
  quarterPeriod,
  resolvePeriod,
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
    const pl = profitAndLoss(ACCOUNTS, entry(date, [['400000', 700], ['743000', -700]]), quarterPeriod(2026, 1));
    expect(pl.revenueTotalCents).toBe(revenue);
  });

  it('a credit note on an expense account lowers the expense; an account netting to zero is left out', () => {
    const lines = [...entry('2026-02-01', [['612300', 8000], ['440000', -8000]]), ...entry('2026-02-02', [['440000', 1000], ['612300', -1000]]), ...entry('2026-02-03', [['657000', 300], ['550000', -300]]), ...entry('2026-02-04', [['550000', 300], ['657000', -300]])];
    const pl = profitAndLoss(ACCOUNTS, lines, quarterPeriod(2026, 1));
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
  it('selects lines by VAT date, not by entry date', () => {
    const lines = [
      ...entry('2026-03-30', [['400000', 40000], ['700100', -40000, { vatRubric: '3b', vatComponent: 'base', vatCodeId: 'VEUD' }]], { vatDate: '2026-04-02' }),
      ...entry('2026-04-01', [['400000', 12100], ['700000', -10000, { vatRubric: '1a', vatComponent: 'base', vatCodeId: 'V21' }], ['451000', -2100, { vatRubric: '1a', vatComponent: 'vat', vatCodeId: 'V21' }]], { vatDate: '2026-03-31' }),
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
    const lines = entry('2026-04-10', [['700000', 10000, { vatRubric: '1a', vatComponent: 'base', vatCodeId: 'V21' }], ['451000', 2100, { vatRubric: '1a', vatComponent: 'vat', vatCodeId: 'V21' }], ['400000', -12100]]);
    expect(vatReport(lines, quarterPeriod(2026, 2))).toMatchObject({ rubrics: { '1a': { baseCents: -10000, vatCents: -2100 } }, totalCents: -2100 });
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
    const icp = icpList([l3b(-40000, '2026-02-02', null), l3b(-1000, '2026-02-03', customer(null, 'Zonder btw-nummer', 'c9'))], quarterPeriod(2026, 1));
    expect(icp.items).toEqual([
      { vatId: null, countryCode: null, name: null, contactId: null, servicesCents: 40000 },
      { vatId: null, countryCode: 'DE', name: 'Zonder btw-nummer', contactId: 'c9', servicesCents: 1000 },
    ]);
    expect(icp).toMatchObject({ totalCents: 41000, missingVatIdCents: 41000 });
  });

  it('Greece uses EL as VAT prefix', () => {
    expect(icpList([l3b(-100, '2026-02-02', customer('EL123456789', 'Pelatis', 'c3', 'GR'))], quarterPeriod(2026, 1)).items[0]?.countryCode).toBe('EL');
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
    for (const period of [quarterPeriod(2026, 1), { from: '2026-01-01', to: '2026-02-15' }, yearPeriod(2025)]) {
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
});
