import { describe, expect, it } from 'vitest';
import { DividendError, appropriation, dividendTests, netAssets, returnDeadline, withholding, withholdingRateBps } from './dividend';
import { dividendDocuments } from './dividend-documents';

const books = [
  { code: '200000', balanceCents: 5_000 }, { code: '210000', balanceCents: 15_000 }, { code: '240000', balanceCents: 100_000 }, { code: '550000', balanceCents: 200_000 }, { code: '400000', balanceCents: 30_000 },
  { code: '111000', balanceCents: -50_000 }, { code: '130000', balanceCents: -10_000 }, { code: '133000', balanceCents: -40_000 }, { code: '140000', balanceCents: -100_000 }, { code: '150000', balanceCents: -20_000 },
  { code: '160000', balanceCents: -10_000 }, { code: '440000', balanceCents: -70_000 }, { code: '173000', balanceCents: -50_000 },
];

describe('netAssets', () => {
  it('takes provisions, debts, formation expenses and research off the assets', () => {
    // 350.000 of assets, 130.000 of provisions and debts, 20.000 that does not count.
    expect(netAssets(books)).toEqual({ equityCents: 220_000, formationCents: 5_000, researchCents: 15_000, netCents: 200_000, unavailableCents: 80_000, cashCents: 200_000, receivablesCents: 30_000, shortDebtCents: 70_000 });
  });
  it('counts a debt account in debit as a receivable', () => {
    expect(netAssets([...books, { code: '489100', balanceCents: 7_000 }])).toMatchObject({ receivablesCents: 37_000, shortDebtCents: 70_000 });
  });
  it('counts what a reserve that is not free gets or gives', () => {
    expect(netAssets(books, [{ code: '130000', cents: 5_000 }, { code: '133000', cents: -9_000 }]).unavailableCents).toBe(85_000);
  });
});

describe('dividendTests', () => {
  it('asks both tests of a bv and cv, one of an nv, and none of a vof', () => {
    expect((['bv', 'cv', 'nv', 'se', 'vof', 'commv'] as const).map((f) => dividendTests(f))).toEqual([
      { netAssets: true, liquidity: true }, { netAssets: true, liquidity: true }, { netAssets: true, liquidity: false }, { netAssets: true, liquidity: false }, { netAssets: false, liquidity: false }, { netAssets: false, liquidity: false },
    ]);
  });
});

describe('appropriation', () => {
  it('books each part on its own account and balances', () => {
    const lines = appropriation({ availableCents: 100_000, dividendCents: 60_000, moves: [{ accountId: 'legal', code: '130000', cents: 5_000 }, { accountId: 'free', code: '133000', cents: 10_000 }] });
    expect(lines).toEqual([
      { account: { code: '692000' }, cents: 5_000 }, { account: { id: 'legal' }, cents: -5_000 },
      { account: { code: '692100' }, cents: 10_000 }, { account: { id: 'free' }, cents: -10_000 },
      { account: { code: '694000' }, cents: 60_000 }, { account: { code: '471000' }, cents: -60_000 },
    ]);
  });
  it('takes from a reserve what the profit does not cover, and never more than there is', () => {
    const from = { availableCents: 10_000, dividendCents: 30_000 };
    expect(() => appropriation({ ...from, moves: [] })).toThrow(DividendError);
    const lines = appropriation({ ...from, moves: [{ accountId: 'free', code: '133000', cents: -20_000 }] });
    expect(lines.slice(0, 2)).toEqual([{ account: { id: 'free' }, cents: 20_000 }, { account: { code: '792000' }, cents: -20_000 }]);
    expect(lines.reduce((n, l) => n + l.cents, 0)).toBe(0);
  });
  it('can take a loss from the reserves without a dividend, and refuses nothing at all', () => {
    expect(appropriation({ availableCents: -50_000, dividendCents: 0, moves: [{ accountId: 'free', code: '133000', cents: -20_000 }] })).toHaveLength(2);
    expect(() => appropriation({ availableCents: 1, dividendCents: 0, moves: [] })).toThrow('nothing');
  });
});

describe('the withholding tax', () => {
  it.each([
    ['ordinary', '2026-03-01', undefined, 3000],
    ['reduced', '2026-06-30', undefined, 1500],
    ['reduced', '2026-07-01', undefined, 1800],
    ['reduced_second_year', '2026-07-01', undefined, 2000],
    ['exempt', '2026-07-01', undefined, 0],
    // Reserves of a year that ended before 31 December 2025: 20, 6,5 and 5%.
    ['liquidation_reserve', '2026-07-01', 2024, 2000],
    ['liquidation_reserve', '2027-01-01', 2023, 650],
    ['liquidation_reserve', '2026-12-31', 2023, 2000],
    ['liquidation_reserve', '2026-12-31', 2021, 650],
    ['liquidation_reserve', '2027-01-01', 2021, 500],
    // Of a later year: 30 and 9,8%.
    ['liquidation_reserve', '2028-12-31', 2025, 3000],
    ['liquidation_reserve', '2029-01-01', 2025, 980],
    ['liquidation_reserve', '2032-12-31', 2025, 980],
  ] as const)('is for %s granted on %s (reserve of %s) %d', (kind, date, reserveYear, bps) => {
    expect(withholdingRateBps({ kind, reserveYear }, date)).toBe(bps);
  });
  it('knows no rate before 2026, nor for a reserve without its year', () => {
    expect(() => withholdingRateBps({ kind: 'ordinary' }, '2025-12-31')).toThrow('rate_unknown');
    expect(() => withholdingRateBps({ kind: 'liquidation_reserve' }, '2026-12-31')).toThrow('reserve_year');
    expect(() => withholdingRateBps({ kind: 'liquidation_reserve', reserveYear: 2026 }, '2026-12-31')).toThrow('reserve_year');
  });
  it('is rounded per part, and the parts are the whole dividend', () => {
    const parts = [{ kind: 'ordinary' as const, cents: 10_001 }, { kind: 'liquidation_reserve' as const, reserveYear: 2022, cents: 999 }];
    expect(withholding(parts, 11_000, '2026-09-01')).toEqual({ parts: [{ ...parts[0], rateBps: 3000, withheldCents: 3_000 }, { ...parts[1], rateBps: 650, withheldCents: 65 }], withheldCents: 3_065, netCents: 7_935 });
    expect(() => withholding(parts, 12_000, '2026-09-01')).toThrow('parts_total');
  });
  it('is declared within 15 days', () => {
    expect(returnDeadline('2026-12-20')).toBe('2027-01-04');
  });
});

describe('dividendDocuments', () => {
  const facts = { name: 'Voorbeeld', formLabel: 'Besloten vennootschap', form: 'bv' as const, enterpriseNumber: '0123.456.749', seat: 'Dorp 1, 9000 Gent', date: '2026-12-31', dividendCents: 60_000, moves: [{ label: '130000 Wettelijke reserve', cents: 5_000 }], carriedCents: 35_000, netCents: 200_000, unavailableCents: 80_000, cashCents: 1, receivablesCents: 2, shortDebtCents: 3 };
  it('makes a report and minutes that say they are drafts and leave the judgement open', () => {
    const d = dividendDocuments(facts);
    for (const text of [d.report!, d.minutes]) {
      expect(text).toMatch(/^ONTWERP/);
      expect(text).toContain('accountant of advocaat');
      expect(text).toContain('Voorbeeld');
    }
    expect(d.report).toContain('[');
    expect(d.report).toContain('5:143');
    expect(d.minutes).toContain('boekjaar 2026');
    expect(d.minutes).toContain('EUR 600,00');
  });
  it('makes no report about the liquidity test for an nv, and names the date of a dividend during the year', () => {
    const d = dividendDocuments({ ...facts, form: 'nv', date: '2026-06-15' });
    expect(d.report).toBeNull();
    expect(d.minutes).toContain('tussentijdse');
    expect(d.minutes).toContain('7:212');
  });
});
