import { describe, expect, it } from 'vitest';
import balans from '../../../tests/fixtures/belgie/balans.json';
import btwOverzicht from '../../../tests/fixtures/belgie/btw-overzicht.json';
import winstEnVerlies from '../../../tests/fixtures/belgie/winst-en-verlies.json';
import { isBalanced } from '../journal';
import { BELGIAN_CHART } from './seed-data';
import { buildTestAdministrationEntries } from '../test-administration';
import { type Grid, negativeGrids, purchaseGrid, sumGrids } from './grids';

const entries = buildTestAdministrationEntries((code) => code, 'BE');
const allLines = entries.flatMap((e) => e.lines);

type Line = Parameters<typeof sumGrids>[0][number];
const base = (vatRubric: Line['vatRubric'], amountCents: number, accountCode?: string): Line => ({ amountCents, vatRubric, vatComponent: 'base', accountCode });
const vat = (vatRubric: Line['vatRubric'], amountCents: number): Line => ({ amountCents, vatRubric, vatComponent: 'vat' });

describe('purchaseGrid (BE2)', () => {
  it.each([
    ['604000', '81'],
    ['602000', '81'],
    ['612300', '82'],
    ['650000', '82'],
    ['240100', '83'],
    ['416000', '82'],
    [null, '82'],
  ])('%s -> %s', (code, grid) => {
    expect(purchaseGrid(code)).toBe(grid);
  });
});

describe('sumGrids', () => {
  it.each<[string, Line[], Partial<Record<Grid, number>>, number]>([
    ['a sale at 21%', [base('03', -10000), vat('54', -2100)], { '03': 10000, '54': 2100 }, 2100],
    ['a sales credit note has its own grids', [base('49', 10000), vat('64', 2100)], { '49': 10000, '64': 2100 }, -2100],
    ['a purchase of goods', [base('IN', 10000, '604000'), vat('59', 2100)], { '81': 10000, '59': 2100 }, -2100],
    ['a fixed asset', [base('IN', 10000, '240100'), vat('59', 2100)], { '83': 10000, '59': 2100 }, -2100],
    ['a purchase credit note lowers 82 and is in 85 and 63', [base('INC', -10000, '612300'), vat('63', -2100)], { '82': -10000, '85': 10000, '63': 2100 }, 2100],
    ['a service from the EU', [base('88', 8000, '612300'), vat('55', -1680), vat('59', 1680)], { '82': 8000, '88': 8000, '55': 1680, '59': 1680 }, 0],
    ['work by a co-contractor', [base('87', 10000, '602000'), vat('56', -2100), vat('59', 2100)], { '81': 10000, '87': 10000, '56': 2100, '59': 2100 }, 0],
    ['a credit note on an EU service', [base('88C', -8000, '612300'), vat('62', 1680), vat('62', -1680)], { '82': -8000, '88': -8000, '84': 8000 }, 0],
    ['an EU service only has a base', [base('44', -40000)], { '44': 40000 }, 0],
    ['lines without a tag count nowhere', [{ amountCents: 5, vatRubric: null, vatComponent: null }], {}, 0],
  ])('%s', (_name, lines, grids, total) => {
    const r = sumGrids(lines);
    expect(Object.fromEntries(Object.entries(r.grids).filter(([, c]) => c !== 0))).toEqual(grids);
    expect(r.totalCents).toBe(total);
    expect(r.dueCents - r.deductibleCents).toBe(total);
  });

  it('negativeGrids names what the form cannot hold (BE6)', () => {
    expect(negativeGrids(sumGrids([base('INC', -10000, '612300')]))).toEqual(['82']);
    expect(negativeGrids(sumGrids([base('03', -10000)]))).toEqual([]);
  });
});

describe('fixed test administration (hand-calculated in tests/fixtures/verwacht)', () => {
  it('books the VAT codes of its documents and contains a credit note', () => {
    const used = new Set(entries.flatMap((e) => e.document.lines.map((l) => l.vatCode)));
    expect(used.size).toBe(14);
    expect(entries.some((e) => e.document.documentKind === 'credit_note')).toBe(true);
  });

  it('every entry balances', () => {
    for (const e of entries) expect(isBalanced(e.lines)).toBe(true);
  });

  it('VAT return equals btw-overzicht.json', () => {
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    expect(sumGrids(allLines.map((l) => ({ ...l, accountCode: l.accountId })))).toEqual(expected);
  });

  it('profit and loss and balance sheet equal the hand-calculated values', () => {
    const balances = new Map<string, number>();
    for (const l of allLines) balances.set(l.accountId, (balances.get(l.accountId) ?? 0) + l.amountCents);
    const type = (code: string) => BELGIAN_CHART.find((a) => a.code === code)?.type;
    const revenue: Record<string, number> = {};
    const expenses: Record<string, number> = {};
    let assets = 0;
    let liabilities = 0;
    for (const [code, bal] of balances) {
      if (bal === 0) continue;
      const t = type(code);
      if (t === 'revenue') revenue[code] = -bal;
      else if (t === 'expense') expenses[code] = bal;
      else if (t === 'asset') assets += bal;
      else liabilities -= bal;
    }
    const revenueTotal = Object.values(revenue).reduce((a, b) => a + b, 0);
    const expenseTotal = Object.values(expenses).reduce((a, b) => a + b, 0);
    expect({ revenue, expenses, revenueTotalCents: revenueTotal, expenseTotalCents: expenseTotal, resultCents: revenueTotal - expenseTotal }).toEqual({
      revenue: winstEnVerlies.revenue,
      expenses: winstEnVerlies.expenses,
      revenueTotalCents: winstEnVerlies.revenueTotalCents,
      expenseTotalCents: winstEnVerlies.expenseTotalCents,
      resultCents: winstEnVerlies.resultCents,
    });
    for (const [code, bal] of Object.entries(balans.balances)) expect(balances.get(code)).toBe(bal);
    expect(assets).toBe(balans.assetsCents);
    expect(liabilities).toBe(balans.liabilitiesCents);
    expect(assets - liabilities).toBe(balans.resultCents);
  });
});
