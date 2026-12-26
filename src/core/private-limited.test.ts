import { describe, expect, it } from 'vitest';
import { type LedgerAccountDef, SHARED_CHART } from './ledger-chart';
import { appropriatesResult, chartOf, closesAtYearEnd, legalFormProfile, ownerBooking, planEquityAccounts } from './legal-form-profiles';
import { type ReportAccount, type ReportLine, balanceSheet, profitAndLoss } from './reports';
import { STANDARD_CHART } from './seed-data';
import { buildYearClosing } from './vat-closing';
import { type XafFile, suggestAccountMapping } from './xaf';

// PLAN.md fase 11: what the profile of the bv changes in the pure functions.

const BV = legalFormProfile('private_limited');
const SOLE = legalFormProfile('sole_proprietorship');
const chart = chartOf(BV);
const accounts = (defs: readonly LedgerAccountDef[]): ReportAccount[] => defs.map((a) => ({ id: a.code, code: a.code, name: a.name, type: a.type, systemRole: a.systemRole }));
let no = 0;
const entry = (date: string, lines: [string, number][], over: Partial<ReportLine> = {}): ReportLine[] => {
  no += 1;
  expect(lines.reduce((a, l) => a + l[1], 0)).toBe(0);
  return lines.map(([accountId, amountCents], i) => ({ entryId: `e${no}`, entryNo: no, date, vatDate: date, sourceType: 'manual', entryDescription: 'x', lineNo: i + 1, accountId, amountCents, ...over }));
};
const amounts = (rows: { code: string; amountCents: number }[]) => Object.fromEntries(rows.map((r) => [r.code, r.amountCents]));

describe('the profile of a bv', () => {
  it('keeps capital and reserves, and closes revenue, expenses and corporate income tax', () => {
    for (const a of chart) expect([a.code, a.closesAtYearEnd]).toEqual([a.code, a.type === 'revenue' || a.type === 'expense']);
    expect(closesAtYearEnd(BV, 'equity')).toBe(false);
    expect(chart.map((a) => a.code)).toEqual(chart.map((a) => a.code).toSorted());
  });

  it('books the owner on one current account; the eenmanszaak keeps its private accounts', () => {
    expect(ownerBooking(BV)).toEqual({ deposits: 'shareholder_current_account', withdrawals: 'shareholder_current_account' });
    expect(ownerBooking(SOLE)).toEqual({ deposits: 'private_deposits', withdrawals: 'private_withdrawals' });
    expect([appropriatesResult(BV), appropriatesResult(SOLE)]).toEqual([true, false]);
  });

  it('adds its own part of the chart and archives the unused equity of the eenmanszaak, without clashing codes', () => {
    const existing = STANDARD_CHART.map((a) => ({ id: a.code, code: a.code, type: a.type, systemRole: a.systemRole, closesAtYearEnd: a.closesAtYearEnd }));
    const r = planEquityAccounts({ chosen: BV, previous: SOLE, existing, booked: false });
    expect(r.archive.map((a) => a.code)).toEqual(['0500', '0510', '0520', '0530']);
    expect(r.add.map((a) => a.code).toSorted()).toEqual(chart.filter((a) => !SHARED_CHART.includes(a)).map((a) => a.code));
    expect(planEquityAccounts({ chosen: BV, previous: SOLE, existing, booked: true })).toEqual({ add: [], archive: [] });
  });
});

describe('closing a year of a bv', () => {
  it('brings the result after tax to Onverdeeld resultaat and touches nothing else', () => {
    const balance: [string, number][] = [['0600', -10000], ['0650', -500], ['1200', 700], ['8000', -5000], ['4200', 1000], ['9000', 760]];
    const r = buildYearClosing({ equityAccountId: '0660', closingLine: BV.words.closingLine, balances: balance.map(([code, balanceCents]) => ({ ...chart.find((a) => a.code === code)!, accountId: code, balanceCents })) });
    expect(r).toMatchObject({ resultCents: 3240, privateCents: 0 });
    expect(Object.fromEntries(r.lines.map((l) => [l.accountId, l.amountCents]))).toEqual({ '8000': 5000, '4200': -1000, '9000': -760, '0660': -3240 });
  });
});

describe('the reports of a bv', () => {
  const period = { from: '2025-01-01', to: '2025-12-31' };

  it('shows the result before tax, the tax and the result after tax', () => {
    const lines = [...entry('2025-03-01', [['1000', 900], ['8000', -1000], ['4200', 100]]), ...entry('2025-12-31', [['9000', 171], ['1700', -171]])];
    const pl = profitAndLoss(accounts(chart), lines, period);
    expect(pl).toMatchObject({ expenseTotalCents: 100, resultBeforeTaxCents: 900, corporateIncomeTaxCents: 171, resultCents: 729 });
    expect(amounts(pl.expenses)).toEqual({ '4200': 100 });
    expect(profitAndLoss(accounts(chart), [], period)).toMatchObject({ resultBeforeTaxCents: 0, corporateIncomeTaxCents: 0, resultCents: 0 });
    expect(Object.keys(profitAndLoss(accounts(STANDARD_CHART), [], period))).not.toContain('resultBeforeTaxCents');
  });

  it('puts a current account and the corporate income tax on the side of their balance', () => {
    const debt = entry('2025-01-01', [['1000', 600], ['1200', -100], ['1210', -200], ['1700', -300]]);
    const claim = entry('2025-02-01', [['1000', -900], ['1200', 300], ['1210', 300], ['1700', 300]]);
    const first = balanceSheet(accounts(chart), debt, '2025-01-31');
    expect([amounts(first.assets), amounts(first.liabilities)]).toEqual([{ '1000': 600 }, { '1200': 100, '1210': 200, '1700': 300 }]);
    const second = balanceSheet(accounts(chart), [...debt, ...claim], '2025-02-28');
    expect([amounts(second.assets), amounts(second.liabilities)]).toEqual([{ '1000': -300, '1200': 200, '1210': 100 }, {}]);
    expect(second).toMatchObject({ balanced: true, balances: { '1200': 200, '1210': 100, '1000': -300 } });
    // Other debts stay debts, also with a debit balance.
    expect(amounts(balanceSheet(accounts(chart), entry('2025-01-01', [['1710', 50], ['1000', -50]]), '2025-01-31').liabilities)).toEqual({ '1710': -50 });
  });

  it('says whether the balance sheet is from before the appropriation', () => {
    const profit = entry('2025-03-01', [['1000', 1000], ['8000', -1000]]);
    const close = entry('2025-12-31', [['8000', 1000], ['0660', -1000]], { sourceType: 'year_close', fiscalYearClosingId: 'c' });
    const decision = entry('2026-05-01', [['0660', 1000], ['0650', -1000]]);
    const flag = (lines: ReportLine[], date: string) => balanceSheet(accounts(chart), lines, date).beforeAppropriation;
    expect(flag(profit, '2025-06-30')).toBe(false); // no finished year yet
    expect(flag(profit, '2025-12-31')).toBe(true);
    expect(flag(profit, '2026-01-31')).toBe(true); // not closed yet
    expect(flag([...profit, ...close], '2025-12-31')).toBe(true);
    expect(flag([...profit, ...close, ...decision], '2026-04-30')).toBe(true);
    expect(flag([...profit, ...close, ...decision], '2026-05-01')).toBe(false);
    expect(flag([], '2025-12-31')).toBe(false);
    expect(balanceSheet(accounts(STANDARD_CHART), [], '2025-12-31')).not.toHaveProperty('beforeAppropriation');
  });
});

describe('the auditfile of a bv', () => {
  it('follows every RGS rule, each to an account of the right kind', () => {
    const rules = [...BV.xafEquity.rgs, ...BV.xafOther.rgs];
    const f = {
      accounts: rules.map(([prefix], i) => ({ id: `r${i}`, description: `Rekening ${i}`, kind: prefix.startsWith('W') ? 'profit_loss' : 'balance', rgsCode: `${prefix}Xyz` })),
      opening: null,
      transactions: [{ lines: rules.map((_, i) => ({ accountId: `r${i}`, amountCents: 1, vat: [] })) }],
    } as unknown as XafFile;
    const out = suggestAccountMapping(f, chart, BV);
    for (const [i, [prefix, code]] of rules.entries()) {
      expect([prefix, out.get(`r${i}`)]).toEqual([prefix, { kind: 'existing', code }]);
      expect([prefix, ['revenue', 'expense'].includes(chart.find((a) => a.code === code)!.type)]).toEqual([prefix, prefix.startsWith('W')]);
    }
  });

  it('proposes revenue for an unknown account with a credit balance, only for a bv', () => {
    const f = { accounts: [{ id: 'x', description: 'Diversen', kind: 'profit_loss', rgsCode: null }], opening: null, transactions: [{ lines: [{ accountId: 'x', amountCents: -5, vat: [] }] }] } as unknown as XafFile;
    expect(suggestAccountMapping(f, chart, BV).get('x')).toMatchObject({ type: 'revenue' });
    expect(suggestAccountMapping(f, STANDARD_CHART, SOLE).get('x')).toMatchObject({ type: 'expense' });
  });

  const rows: [id: string, description: string, kind: 'balance' | 'profit_loss', rgs: string | null, target: string | null][] = [
    ['a1', 'Aandelen', 'balance', 'BEivGokGea', '0600'],
    ['a2', 'Agioreserve', 'balance', null, '0610'],
    ['a3', 'Reserve deelnemingen', 'balance', 'BEivWerRed', '0630'],
    ['a4', 'Statutair', 'balance', 'BEivStrStr', '0640'],
    ['a5', 'Algemene reserve', 'balance', null, '0650'],
    ['a6', 'Winst vorig jaar', 'balance', 'BEivOreOvw', '0660'],
    ['a7', 'Resultaat voorgaande boekjaren', 'balance', null, '0660'],
    ['a8', 'Vermogen overig', 'balance', 'BEivXyz', null],
    ['b1', 'Dochter', 'balance', 'BFvaDigNev', '0300'],
    ['b2', 'Hypotheek', 'balance', 'BLasSakLvl', '0700'],
    ['b3', 'RC DGA', 'balance', 'BVorOvrRcb', '1200'],
    ['b4', 'RC groep', 'balance', 'BSchSagSg1', '1210'],
    ['b5', 'Vpb', 'balance', 'BSchBepVpb', '1700'],
    ['b6', 'Voorziening', 'balance', 'BVrzOvz', null],
    ['c1', 'Salarissen', 'profit_loss', 'WPerLesLon', '4000'],
    ['c2', 'Vpb last', 'profit_loss', 'WBelBgrBgr', '9000'],
    ['c3', 'Dividend dochter', 'profit_loss', 'WRedAirAwd', '8700'],
    ['c4', 'Vennootschapsbelasting', 'profit_loss', null, '9000'],
    ['c5', 'Dividend deelneming', 'profit_loss', null, '8700'],
    ['c6', 'Rentebaten', 'profit_loss', null, '8800'],
    ['c7', 'Rentelasten', 'profit_loss', null, '4530'],
    ['c8', 'Te betalen dividendbelasting', 'balance', null, '1740'],
    ['c9', 'Vennootschapsbelasting', 'balance', null, '1700'],
    ['d1', 'Vennootschapsbelasting vorig jaar', 'balance', null, null],
  ];
  const file = {
    accounts: rows.map(([id, description, kind, rgsCode]) => ({ id, description, kind, rgsCode })),
    opening: null,
    transactions: [{ lines: rows.map(([id]) => ({ accountId: id, amountCents: 1, vat: [] })) }],
  } as unknown as XafFile;

  it('puts capital, reserves and the accounts of a bv on their own accounts', () => {
    const out = suggestAccountMapping(file, chart, BV);
    for (const [id, , , , target] of rows) if (target) expect([id, out.get(id)]).toEqual([id, { kind: 'existing', code: target }]);
    // The name of the expense does not count for a balance account.
    expect(out.get('d1')).toMatchObject({ kind: 'new', type: 'asset' });
    // Equity without a rule becomes an equity account of its own, and a provision a liability.
    expect(out.get('a8')).toMatchObject({ kind: 'new', type: 'equity' });
    expect(out.get('b6')).toMatchObject({ kind: 'new', type: 'liability' });
  });
});
