import { describe, expect, it } from 'vitest';
import maatschap from '../../tests/fixtures/verwacht/maatschap-zonder-btw.json';
import three from '../../tests/fixtures/verwacht/vof-drie-vennoten.json';
import two from '../../tests/fixtures/verwacht/vof-twee-vennoten.json';
import { validateBookingRule } from './booking-rules';
import { SHARED_CHART } from './ledger-chart';
import { chartOf, legalFormProfile } from './legal-form-profiles';
import { SUPPORTED_LEGAL_FORMS } from './legal-forms';
import {
  DistributionError, FULL_SHARE_PPM, type PartnerBalance, buildPartnershipClosing, equalShares, formatSharePercentage, isPartnerAccountCode, parseSharePercentage,
  partnerAccounts, partnerCapital, proposeDistribution, validateDistribution, validatePartners,
} from './partners';
import { STANDARD_CHART } from './seed-data';
import { type XafFile, suggestAccountMapping } from './xaf';

const THIRDS = [333333, 333333, 333334];

describe('percentages', () => {
  it.each([['50', 500000], ['33,3333', 333333], ['33.3', 333000], ['100', 1000000], ['0', 0], [' 12,5 % ', 125000]])('reads %s', (text, ppm) => {
    expect(parseSharePercentage(text)).toBe(ppm);
  });
  it.each(['', '-1', '100,0001', '101', '33,33333', '1.000,5', 'abc', '1e2', '5,'])('refuses %j', (text) => {
    expect(parseSharePercentage(text)).toBeNull();
  });
  it.each([[500000, '50'], [333333, '33,3333'], [333000, '33,3'], [1, '0,0001'], [1000000, '100'], [0, '0']])('writes %i', (ppm, text) => {
    expect(formatSharePercentage(ppm)).toBe(text);
    expect(parseSharePercentage(text)).toBe(ppm);
  });
  it('makes equal shares of exactly 100%', () => {
    for (let n = 2; n <= 9; n++) expect(equalShares(n).reduce((a, b) => a + b, 0)).toBe(FULL_SHARE_PPM);
    expect(equalShares(3)).toEqual([333334, 333333, 333333]);
  });
});

describe('the partners', () => {
  const partners = (...shares: number[]) => shares.map((profitSharePpm, i) => ({ name: `V${i}`, profitSharePpm }));
  it('are two to nine, with their own name, together exactly 100%', () => {
    expect(validatePartners(partners(600000, 400000))).toEqual([]);
    expect(validatePartners(partners(...THIRDS))).toEqual([]);
    expect(validatePartners(partners(1000000, 0))).toEqual([]);
    expect(validatePartners(partners(...equalShares(9)))).toEqual([]);
    expect(validatePartners(partners(1000000))).toEqual([expect.stringContaining('2 tot 9')]);
    expect(validatePartners(partners(...equalShares(10)))).toEqual([expect.stringContaining('2 tot 9')]);
    expect(validatePartners(partners(333333, 333333, 333333))).toEqual([expect.stringContaining('99,9999%')]);
    expect(validatePartners(partners(1100000, -100000))).toEqual([expect.stringContaining('0 tot en met 100')]);
    expect(validatePartners(partners(500000.5, 499999.5))).toEqual([expect.stringContaining('0 tot en met 100')]);
    expect(validatePartners([{ name: 'Anna', profitSharePpm: 500000 }, { name: ' anna ', profitSharePpm: 500000 }])).toEqual([expect.stringContaining('eigen naam')]);
    expect(validatePartners([{ name: 'Anna', profitSharePpm: 500000 }, { name: ' ', profitSharePpm: 500000 }])).toEqual([expect.stringContaining('de naam in')]);
  });

  it('each have four equity accounts, of which only capital stays after the year', () => {
    const accounts = partnerAccounts({ name: 'Anna', position: 1 }, new Set());
    expect(accounts.map((a) => [a.role, a.code, a.name, a.type, a.closesAtYearEnd])).toEqual([
      ['capital', '0910', 'Kapitaal Anna', 'equity', false],
      ['deposits', '0911', 'Privéstortingen Anna', 'equity', true],
      ['withdrawals', '0912', 'Privé-opnamen Anna', 'equity', true],
      ['income_tax', '0913', 'Privé: inkomstenbelasting en Zvw Anna', 'equity', true],
    ]);
    expect(partnerAccounts({ name: 'Anna', position: 1 }, new Set(['0910', '0912'])).map((a) => a.code)).toEqual(['0911', '0913', '0914', '0915']);
  });

  it('have codes no legal form uses', () => {
    const codes = Array.from({ length: 9 }, (_, i) => partnerAccounts({ name: 'x', position: i + 1 }, new Set())).flat().map((a) => a.code);
    expect(new Set(codes).size).toBe(36);
    expect(codes.every(isPartnerAccountCode)).toBe(true);
    const used = [...SHARED_CHART, ...SUPPORTED_LEGAL_FORMS.flatMap((f) => chartOf(legalFormProfile(f)))].map((a) => a.code);
    expect(used.filter((c) => isPartnerAccountCode(c))).toEqual([]);
  });
});

describe('the proposed division', () => {
  const amounts = (result: number, shares: number[]) => proposeDistribution(result, shares.map((profitSharePpm, i) => ({ partnerId: `p${i}`, profitSharePpm }))).map((a) => a.amountCents);

  it.each([
    ['two partners, profit', 1966447, [600000, 400000], Object.values(two['2024'].proposal)],
    ['two partners, loss', -523553, [600000, 400000], Object.values(two['2025'].proposal)],
    ['three partners, profit', 410000, THIRDS, Object.values(three['2024'].proposal)],
    ['three partners, loss', -10001, THIRDS, Object.values(three['2025'].proposal)],
    ['a tie goes to the first', 283949, [500000, 500000], Object.values(maatschap['2024'].proposal)],
    ['one cent', 1, THIRDS, [0, 0, 1]],
    ['no result', 0, THIRDS, [0, 0, 0]],
    ['a partner without a share', 101, [1000000, 0], [101, 0]],
  ])('%s', (_, result, shares, expected) => {
    expect(amounts(result, shares)).toEqual(expected);
  });

  it('is always exactly the result', () => {
    for (let r = -500; r <= 500; r += 7) for (const shares of [THIRDS, [600000, 400000], equalShares(7), [1, 999999]]) expect(amounts(r, shares).reduce((a, b) => a + b, 0)).toBe(r);
    const large = 900_000_000_000_001;
    expect(amounts(large, THIRDS).reduce((a, b) => a + BigInt(b), 0n)).toBe(BigInt(large));
  });
});

describe('the division someone fills in', () => {
  it('names every partner once and is exactly the result', () => {
    const d = (a: number, b: number) => [{ partnerId: 'a', amountCents: a }, { partnerId: 'b', amountCents: b }];
    expect(validateDistribution(100, ['a', 'b'], d(150, -50))).toEqual([]);
    expect(validateDistribution(0, ['a', 'b'], d(50, -50))).toEqual([]);
    expect(validateDistribution(100, ['a', 'b'], d(50, 49))).toEqual([expect.stringContaining('EUR 0,99')]);
    expect(validateDistribution(100, ['a', 'b'], [d(100, 0)[0]!])).toEqual([expect.stringContaining('precies één bedrag')]);
    expect(validateDistribution(100, ['a', 'b'], [...d(50, 50), { partnerId: 'a', amountCents: 0 }])).toEqual([expect.stringContaining('precies één bedrag')]);
    expect(validateDistribution(100, ['a', 'b'], [{ partnerId: 'a', amountCents: 50 }, { partnerId: 'c', amountCents: 50 }])).toEqual([expect.stringContaining('precies één bedrag')]);
  });
});

const capitalAccounts = new Map([['a', 'capA'], ['b', 'capB']]);
const balance = (accountId: string, type: string, balanceCents: number, partnerId: string | null = null, closesAtYearEnd = type !== 'asset'): PartnerBalance => ({ accountId, type, systemRole: null, closesAtYearEnd, balanceCents, partnerId });

describe('the closing entry', () => {
  const balances = [
    balance('bank', 'asset', 10000), balance('sales', 'revenue', -9000), balance('costs', 'expense', 2000),
    balance('capA', 'equity', -500, 'a', false), balance('depA', 'equity', -4000, 'a'), balance('wdA', 'equity', 1000, 'a'), balance('taxB', 'equity', 500, 'b'),
  ];
  const sums = (lines: { accountId: string; amountCents: number }[]) => lines.reduce<Record<string, number>>((m, l) => ({ ...m, [l.accountId]: (m[l.accountId] ?? 0) + l.amountCents }), {});

  it('moves the result as divided, and private to the capital of the same partner', () => {
    const c = buildPartnershipClosing({ balances, capitalAccounts, distribution: [{ partnerId: 'a', amountCents: 8000 }, { partnerId: 'b', amountCents: -1000 }] });
    expect(c).toMatchObject({ resultCents: 7000, privateCents: -2500 });
    expect(sums(c.lines)).toEqual({ sales: 9000, costs: -2000, depA: 4000, wdA: -1000, taxB: -500, capA: -8000 - 3000, capB: 1000 + 500 });
    expect(c.lines.reduce((a, l) => a + l.amountCents, 0)).toBe(0);
    expect(c.lines.filter((l) => l.accountId === 'capB').map((l) => l.description)).toEqual(['Aandeel in het verlies', 'Privé naar kapitaal']);
  });

  it('refuses a division that is not exactly the result, and private without a partner', () => {
    expect(() => buildPartnershipClosing({ balances, capitalAccounts, distribution: [{ partnerId: 'a', amountCents: 7001 }, { partnerId: 'b', amountCents: 0 }] })).toThrow(DistributionError);
    expect(() => buildPartnershipClosing({ balances: [balance('own', 'equity', -5)], capitalAccounts, distribution: [{ partnerId: 'a', amountCents: 0 }, { partnerId: 'b', amountCents: 0 }] })).toThrow(/belongs to no partner/);
  });

  it('is empty for a year with nothing in it, and can divide a zero result', () => {
    expect(buildPartnershipClosing({ balances: [], capitalAccounts, distribution: [{ partnerId: 'a', amountCents: 0 }, { partnerId: 'b', amountCents: 0 }] })).toEqual({ resultCents: 0, privateCents: 0, lines: [] });
    expect(sums(buildPartnershipClosing({ balances: [], capitalAccounts, distribution: [{ partnerId: 'a', amountCents: 5 }, { partnerId: 'b', amountCents: -5 }] }).lines)).toEqual({ capA: -5, capB: 5 });
  });
});

describe('the capital per partner', () => {
  const accounts = [
    { accountId: 'capA', partnerId: 'a', role: 'capital' }, { accountId: 'depA', partnerId: 'a', role: 'deposits' }, { accountId: 'wdA', partnerId: 'a', role: 'withdrawals' },
    { accountId: 'taxA', partnerId: 'a', role: 'income_tax' }, { accountId: 'capB', partnerId: 'b', role: 'capital' },
  ] as const;
  const line = (date: string, accountId: string, amountCents: number, extra: { sourceType?: string; isClosing?: boolean } = {}) => ({ date, accountId, amountCents, sourceType: 'manual', ...extra });

  it('adds up from the opening to the closing balance', () => {
    const closing = { sourceType: 'year_close', isClosing: true };
    const lines = [
      line('2023-06-01', 'depA', -100), line('2024-01-01', 'capA', -1000, { sourceType: 'opening_balance' }), line('2024-01-01', 'depA', -50), line('2024-02-01', 'wdA', 300), line('2024-03-01', 'taxA', 20),
      line('2024-04-01', 'capA', -400), line('2024-05-01', 'bank', 999), line('2025-01-01', 'capA', -7),
      line('2024-12-31', 'depA', 150, closing), line('2024-12-31', 'wdA', -300, closing), line('2024-12-31', 'taxA', -20, closing), line('2024-12-31', 'capA', 170 - 600, closing), line('2024-12-31', 'capB', 80, closing),
    ];
    expect(partnerCapital(['a', 'b'], accounts, lines, 2024)).toEqual([
      { partnerId: 'a', openingCents: 1100, depositsCents: 50, withdrawalsCents: -300, incomeTaxCents: -20, otherCents: 400, profitShareCents: 600, closingCents: 1830 },
      { partnerId: 'b', openingCents: 0, depositsCents: 0, withdrawalsCents: 0, incomeTaxCents: 0, otherCents: 0, profitShareCents: -80, closingCents: -80 },
    ]);
  });

  it('counts a reopened closing as nothing', () => {
    const c = { sourceType: 'year_close', isClosing: true };
    const [a] = partnerCapital(['a'], accounts, [line('2024-12-31', 'capA', -600, c), line('2024-12-31', 'capA', 600, c)], 2024);
    expect(a).toMatchObject({ profitShareCents: 0, closingCents: 0 });
  });
});

describe('the accounts of an auditfile', () => {
  const chart = ['Anna', 'Bram'].flatMap((name, i) => partnerAccounts({ name, position: i + 1 }, new Set()).map((a) => ({ code: a.code, name: a.name, type: a.type, systemRole: null, partner: { position: i + 1, name, role: a.role } })));
  const suggest = (rows: [id: string, description: string, rgs: string | null, cents?: number][], software: string | null = null) => {
    const f = {
      header: { softwareDesc: software }, accounts: rows.map(([id, description, rgsCode]) => ({ id, description, kind: 'balance', rgsCode })), opening: null,
      transactions: [{ journalId: 'M', lines: rows.map(([id, , , cents]) => ({ accountId: id, amountCents: cents ?? 1, vat: [] })) }],
    } as unknown as XafFile;
    const out = suggestAccountMapping(f, [...STANDARD_CHART.filter((a) => a.type !== 'equity').map((a) => ({ code: a.code, name: a.name, type: a.type, systemRole: a.systemRole ?? null })), { code: '0900', name: 'Onverdeeld resultaat', type: 'equity' as const, systemRole: 'equity' as const }, ...chart], legalFormProfile('partnership'));
    return Object.fromEntries([...out].map(([id, s]) => [id, s.kind === 'existing' ? s.code : `new ${s.code} ${s.type}`]));
  };

  it('go by the name of the partner, else by the number in the RGS code', () => {
    expect(suggest([
      ['a', 'Eigen vermogen', 'BEivKapOnd'], ['b', 'Stortingen', 'BEivKapPrs'], ['c', 'Eigen vermogen 2', 'BEivKa2Ond'], ['d', 'Opnamen 2', 'BEivKa2Pro'], ['e', 'Belasting 2', 'BEivKa2Pbe'],
      ['f', 'Kapitaal Bram', 'BEivKapOnd'], ['g', 'Privé opnamen Anna', null], ['h', 'Onverdeelde winst', 'BEivOre'],
    ])).toEqual({ a: '0910', b: '0911', c: '0920', d: '0922', e: '0923', f: '0920', g: '0912', h: '0900' });
  });

  it('are left to the user when the file does not say whose they are', () => {
    expect(suggest([['a', 'Eigen vermogen', 'BEivKapOnd']])).toEqual({ a: 'new a equity' });
    expect(suggest([['a', 'Kapitaal Anna en Bram', 'BEivKapOnd']])).toEqual({ a: 'new a equity' });
    // A partner named in an account that is no equity.
    expect(suggest([['a', 'Lening Anna', 'BVorOvr']])).toEqual({ a: '1190' });
  });

  it('of our own file go by their name, also when the partners are in another order', () => {
    expect(suggest([['0910', 'Kapitaal Bram', null], ['0911', 'Privéstortingen Bram', null], ['0920', 'Kapitaal Cas', null]], 'Daelder')).toEqual({ '0910': '0920', '0911': '0921', '0920': 'new X001 equity' });
    // An own account elsewhere in the chart is not about a partner.
    expect(suggest([['0140', 'Kapitaal goed', null]], 'Daelder')).toEqual({ '0140': 'new 0140 asset' });
  });

  it('without an RGS code are equity by their description, and a policy is not', () => {
    expect(suggest([['a', 'Kapitaal vennoot 2', null, -1], ['b', 'Kapitaalverzekering', null], ['c', 'Kapitaalrekening spaar', null]])).toEqual({ a: 'new a equity', b: 'new b asset', c: 'new c asset' });
  });

  it('change nothing for an account of the owner in an eenmanszaak', () => {
    const own = { code: '0950', name: 'Kapitaal extra', type: 'equity' as const, systemRole: null };
    const f = {
      header: { softwareDesc: 'Daelder' }, accounts: [{ id: '0950', description: 'Kapitaal extra', kind: 'balance', rgsCode: null }], opening: null,
      transactions: [{ journalId: 'M', lines: [{ accountId: '0950', amountCents: 1, vat: [] }] }],
    } as unknown as XafFile;
    for (const form of ['sole_proprietorship', 'partnership'] as const) {
      const all = [...STANDARD_CHART.map((a) => ({ code: a.code, name: a.name, type: a.type, systemRole: a.systemRole ?? null })), own, ...(form === 'partnership' ? chart : [])];
      expect(suggestAccountMapping(f, all, legalFormProfile(form)).get('0950')).toEqual({ kind: 'existing', code: '0950' });
    }
  });
});

it('a private rule names a partner in a vof only', () => {
  const rule = { name: 'x', priority: 1, matchField: 'description', matchOperator: 'contains', matchValue: 'x', direction: 'any', action: 'private', ledgerAccountId: null, vatCodeId: null, isActive: true } as const;
  const words = legalFormProfile('partnership').words;
  expect(validateBookingRule(rule, words, true)).toEqual(['Kies de vennoot.']);
  expect(validateBookingRule({ ...rule, partnerId: 'a' }, words, true)).toEqual([]);
  expect(validateBookingRule({ ...rule, action: 'book', ledgerAccountId: 'k', partnerId: 'a' }, words, true)).toEqual(['Een vennoot hoort alleen bij een privéregel.']);
  expect(validateBookingRule({ ...rule, partnerId: 'a' })).toEqual(['Een vennoot opgeven kan alleen bij een vof of maatschap.']);
});
