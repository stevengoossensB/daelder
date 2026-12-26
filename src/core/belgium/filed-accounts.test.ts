import { describe, expect, it } from 'vitest';
import { FILED_BV, filedXbrl } from '../../../tests/helpers/nbb';
import { FiledAccountsError, openingBalance, openingDifferences, parseFiledAccounts } from './filed-accounts';
import { balanceRubrics, dimsKey, rubricDims, SECTION_NAMES, sectionRubrics } from './nbb-rubrics';

const without = (...codes: string[]) => Object.fromEntries(Object.entries(FILED_BV).filter(([c]) => !codes.includes(c)));

describe('the headings', () => {
  it('each has its own place in the taxonomy and its own accounts', () => {
    for (const model of ['capital', 'no_capital'] as const) {
      const keys = SECTION_NAMES.flatMap((s) => sectionRubrics(s, model).map((x) => dimsKey(rubricDims(s, x, 'current'))));
      expect(new Set(keys).size).toBe(keys.length);
      const accounts = (['assets', 'liabilities'] as const).flatMap((s) => sectionRubrics(s, model).flatMap((x) => x.accounts ?? []));
      expect(new Set(accounts).size).toBe(accounts.length);
      // Every part exists.
      for (const s of ['assets', 'liabilities'] as const) {
        const codes = new Set(sectionRubrics(s, model).map((x) => x.code));
        for (const x of sectionRubrics(s, model)) for (const p of x.parts ?? []) expect(codes, p).toContain(p.replace('-', ''));
      }
    }
  });

  it('adds accounts up, subtracts 101 and 19, and names what belongs nowhere', () => {
    const b = balanceRubrics(
      [
        { code: '240000', balanceCents: 1000 }, { code: '240009', balanceCents: -300 }, { code: '451200', balanceCents: 50 }, { code: '550000', balanceCents: 900 },
        { code: '100000', balanceCents: -1500 }, { code: '101000', balanceCents: 500 }, { code: '190000', balanceCents: 100 }, { code: '440000', balanceCents: -757 }, { code: '499000', balanceCents: 7 },
      ],
      'capital',
    );
    expect(b.assets).toMatchObject({ '24': 700, '41': 50, '20/58': 1650 });
    expect(b.liabilities).toMatchObject({ '10': 1000, '10/15': 900, '440/4': 757, '10/49': 1657 });
    expect(b.unmapped).toEqual([{ code: '499000', balanceCents: 7 }]);
  });
});

describe('a filing', () => {
  it('reads both columns, the company and the model', () => {
    const f = parseFiledAccounts(filedXbrl());
    expect(f).toMatchObject({ enterpriseNumber: '0999999922', name: 'Voorbeeld Advies', periodEnd: '2024-12-31', size: 'micro', capital: 'no_capital', otherAmounts: 1 });
    expect(f.current).toMatchObject({ assets: { '24': 1_200_000, '40': 1_500_050, '20/58': 5_000_000 }, liabilities: { '110': 2_000_000, '14': -250_000 }, income: { '9905': -250_000 } });
    expect(f.prior).toMatchObject({ assets: { '20/58': 4_500_000 } });
    // The prefixes in the file are the producer's own choice.
    expect(parseFiledAccounts(filedXbrl().replaceAll('bas:', 'b:').replaceAll('dimension="dim:b"', 'dimension="d:bas"').replaceAll('dimension="dim:', 'dimension="d:'))).toMatchObject({ current: { assets: { '20/58': 5_000_000 } } });
  });

  it.each([
    ['iets anders', '<a/>', 'geen XBRL-bestand'],
    ['een afgebroken bestand', filedXbrl().slice(0, 900), 'geen leesbaar'],
    ['een vereniging', filedXbrl({ entry: 'http://www.nbb.be/be/fr/cbso/fws/26.0/mod/m08/m08-f.xsd' }), 'vennootschap'],
    ['de oude indeling', filedXbrl({ entry: 'http://www.nbb.be/be/fr/pfs/ci/2021-01-01/pfs-mic-2021-01-01.xsd' }), 'oude indeling'],
    ['een andere munt', filedXbrl({ unit: 'iso4217:USD' }), 'in euro'],
    ['een balans zonder totaal', filedXbrl({ current: without('10/49') }), 'niet volledig'],
    ['totalen die verschillen', filedXbrl({ current: { ...FILED_BV, '10/49': '50000.01' } }), 'verschillen'],
    ['een bedrag zonder context', filedXbrl({ extra: '<met:am1 contextRef="weg" unitRef="EUR">1.00</met:am1>' }), 'context'],
  ])('refuses %s', (_, xml, message) => {
    expect(() => parseFiledAccounts(xml)).toThrow(FiledAccountsError);
    expect(() => parseFiledAccounts(xml)).toThrow(message);
  });
});

describe('the opening balance', () => {
  it('balances, matches the filed totals and says what to check', () => {
    const f = parseFiledAccounts(filedXbrl());
    const o = openingBalance(f);
    expect(o.date).toBe('2025-01-01');
    const codes = Object.fromEntries(o.lines.map((l) => [l.account.code, l.amountCents]));
    expect(codes).toEqual({ '240000': 1_200_000, '400900': 1_500_050, '416000': 300_000, '550000': 1_900_000, '490000': 99_950, '110900': -2_000_000, '140000': 250_000, '173000': -1_000_000, '423000': -250_000, '440900': -900_000, '450000': -600_000, '489000': -500_000 });
    expect(o.lines.reduce((n, l) => n + l.amountCents, 0)).toBe(0);
    expect(o.lines.find((l) => l.rubric === '54/58')!.note).toContain('bankrekeningen');
    expect(o.lines.find((l) => l.rubric === '14')).toMatchObject({ account: { type: 'equity' } });
    const accounts = o.lines.map((l) => ({ code: l.account.code, balanceCents: l.amountCents }));
    expect(openingDifferences(f, accounts)).toEqual([]);
    // Moved to another heading: named; within the heading: fine.
    expect(openingDifferences(f, accounts.map((a) => (a.code === '240000' ? { ...a, code: '241000' } : a)))).toEqual([]);
    expect(openingDifferences(f, accounts.map((a) => (a.code === '489000' ? { ...a, code: '451200' } : a))).map((d) => d.code)).toEqual(['45', '450/3', '47/48']);
  });

  it('books a total when the filing gives no details, and refuses details that do not add up', () => {
    const f = parseFiledAccounts(filedXbrl({ current: without('40', '41') }));
    expect(openingBalance(f).lines.find((l) => l.rubric === '40/41')).toMatchObject({ amountCents: 1_800_050 });
    const wrong = parseFiledAccounts(filedXbrl({ current: { ...FILED_BV, '40': '15000.00' } }));
    expect(() => openingBalance(wrong)).toThrow('40/41');
  });
});
