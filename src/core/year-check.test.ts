import { describe, expect, it } from 'vitest';
import { type BankFacts, type YearFacts, findingsOf, yearCheck } from './year-check';

// The checks of a whole year (BE32), with invented facts.

const facts = (over: Partial<YearFacts> = {}): YearFacts => ({
  year: 2025,
  today: '2026-02-10',
  bookkeepingStart: '2025-01-01',
  bank: [],
  withoutDocument: { count: 0, amountCents: 0 },
  draftPurchases: 0,
  draftManualEntries: 0,
  draftSales: 0,
  suspenseCents: 0,
  transfersCents: 0,
  accountIds: { suspense: 's', transfers: null },
  openVatPeriods: [],
  hasVatReturns: true,
  missingDepreciationCents: 0,
  assetDifferences: [],
  brokenAccruals: 0,
  draftAccruals: 0,
  previousYearOpen: false,
  closed: false,
  ...over,
});
const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const bank = (over: Partial<BankFacts> = {}): BankFacts => ({ id: 'b', name: 'Zicht', unprocessed: 0, months: all, firstDay: '2024-06-01', archived: false, imports: [], ...over });
const keys = (f: YearFacts) => findingsOf(f).map((x) => `${x.severity} ${x.key}`);

describe('the findings of a year', () => {
  it('a complete year only has to be closed, and a closed one has nothing left', () => {
    expect(keys(facts({ bank: [bank()] }))).toEqual(['todo close_year']);
    expect(findingsOf(facts({ closed: true }))).toEqual([]);
    expect(yearCheck(facts({ closed: true }), []).next).toBeNull();
  });

  it('reports what is not processed and what does not add up', () => {
    expect(
      keys(
        facts({
          bank: [bank({ unprocessed: 3 })],
          draftPurchases: 1,
          draftSales: 2,
          withoutDocument: { count: 2, amountCents: 12_000 },
          suspenseCents: -500,
          transfersCents: 100,
          draftManualEntries: 1,
          draftAccruals: 1,
          brokenAccruals: 1,
          missingDepreciationCents: 5,
          assetDifferences: [{ account: '240000 Meubilair', differenceCents: 7 }],
          openVatPeriods: [{ label: 'kwartaal 4', end: '2025-12-31' }],
          previousYearOpen: true,
        }),
      ),
    ).toEqual([
      'todo bank_unprocessed:b', 'todo draft_purchases', 'check draft_sales', 'check without_document', 'check suspense', 'check transfers',
      'todo draft_manual_entries', 'todo draft_accruals', 'todo broken_accruals', 'todo depreciation', 'check asset_register', 'todo vat:2025-12-31', 'todo previous_year', 'todo close_year',
    ]);
  });

  it('asks about turnover that the VAT returns do not explain (Belgium)', () => {
    const [f] = findingsOf(facts({ closed: true, unexplainedTurnover: { cents: 0, fingerprint: 'no_vat_code:700000:5,balance_account:499000:-5' } }));
    expect(f).toMatchObject({ key: 'vat_turnover', step: 'vat', severity: 'check', href: '/rapporten/jaareinde/omzet-btw?jaar=2025' });
    expect(findingsOf(facts({ closed: true, unexplainedTurnover: { cents: 0, fingerprint: '' } }))).toEqual([]);
  });

  it('asks about loans without their year-end entry, and about another balance in the ledger (Belgium)', () => {
    const f = findingsOf(facts({ closed: true, loansOpen: ['Bestelwagen'], loanDifferences: [{ account: '173000 Leningen', differenceCents: -500 }] }));
    expect(f.map((x) => [x.key, x.fingerprint])).toEqual([['loans', 'Bestelwagen'], ['loan_register', '173000:-500']]);
    expect(findingsOf(facts({ closed: true, loansOpen: [], loanDifferences: [] }))).toEqual([]);
  });

  it('asks about a debt of the director without interest (Belgium)', () => {
    const [f] = findingsOf(facts({ closed: true, debitWithoutInterest: { days: 31, highestCents: 1_000_000 } }));
    expect(f).toMatchObject({ key: 'current_account_interest', step: 'year_end', severity: 'check', fingerprint: '31:1000000', href: '/rapporten/jaareinde/rekening-courant?jaar=2025' });
  });

  it('every finding links to a screen', () => {
    const f = findingsOf(facts({ suspenseCents: 1, transfersCents: 1 }));
    expect(f.map((x) => x.href)).toEqual(['/rapporten/grootboekkaart?rekening=s&van=2025-01-01&tot=2025-12-31', '/rapporten/kolommenbalans', '/rapporten/periodes?jaar=2025']);
  });

  it('knows which months miss bank data', () => {
    const of = (b: Partial<BankFacts>, over: Partial<YearFacts> = {}) => findingsOf(facts({ bank: [bank(b)], ...over })).find((x) => x.key === 'bank_months:b')?.fingerprint;
    expect(of({ months: [1, 2, 4, 12] })).toBe('3,5,6,7,8,9,10,11');
    // Not before the first data or the start of the books, and not the running month.
    expect(of({ months: [10, 11, 12], firstDay: '2025-10-03' })).toBeUndefined();
    expect(of({ months: [4] }, { bookkeepingStart: '2025-04-01', today: '2025-06-15' })).toBe('5');
    expect(of({ months: [], firstDay: null })).toBeUndefined();
    expect(of({ months: [], archived: true })).toBeUndefined();
  });

  it('knows where the balances of two statements do not connect', () => {
    const imports = [
      { periodStart: '2024-12-01', openingBalanceCents: 1000, storedUntilNextCents: 500 },
      { periodStart: '2025-01-01', openingBalanceCents: 1500, storedUntilNextCents: -200 },
      { periodStart: '2025-02-01', openingBalanceCents: 1200, storedUntilNextCents: 0 },
      { periodStart: '2026-01-01', openingBalanceCents: 9999, storedUntilNextCents: 0 },
    ];
    const gaps = findingsOf(facts({ bank: [bank({ imports })] })).filter((x) => x.key.startsWith('bank_gap'));
    // The gap at the start of 2026 belongs to that year.
    expect(gaps).toMatchObject([{ key: 'bank_gap:b:2025-02-01', fingerprint: '-100', severity: 'check' }]);
    expect(gaps[0]!.message).toContain('01-02-2025');
  });

  it('expects no depreciation or closing while the year is running', () => {
    const c = yearCheck(facts({ today: '2025-06-01', missingDepreciationCents: 100 }), []);
    expect(c.steps.map((s) => [s.step, s.status])).toEqual([['bank', 'done'], ['documents', 'done'], ['accounts', 'done'], ['year_end', 'not_yet'], ['vat', 'done'], ['close', 'not_yet']]);
    expect(c.next).toBeNull();
  });
});

describe('explanations', () => {
  const e = { key: 'suspense', fingerprint: '-500', reason: 'Waarborg, komt terug in januari', by: 'Test', at: '2026-01-05T10:00:00Z' };

  it('take a check away as long as the facts are the same', () => {
    const step = (cents: number) => yearCheck(facts({ suspenseCents: cents }), [e]).steps.find((s) => s.step === 'accounts')!;
    expect(step(-500)).toMatchObject({ status: 'done', findings: [{ explanation: e, outdatedExplanation: null }] });
    expect(step(-600)).toMatchObject({ status: 'check', findings: [{ explanation: null, outdatedExplanation: e }] });
  });

  it('do not take away what has to be done', () => {
    expect(yearCheck(facts({ draftPurchases: 1 }), [{ ...e, key: 'draft_purchases', fingerprint: '1' }]).next).toBe('documents');
  });

  it('there is no VAT step without VAT returns', () => {
    expect(yearCheck(facts({ hasVatReturns: false }), []).steps.map((s) => s.step)).not.toContain('vat');
  });
});
