import { describe, expect, it } from 'vitest';
import { type AccountType, STANDARD_VAT_CODES, type SystemRole } from './seed-data';
import { STANDARD_CHART } from './seed-data';
import { type ImportMapping, XafError, bankAccountsOf, buildTransactionEntries, deriveOpenItems, isValidIban, parseXaf, suggestAccountMapping, validateMapping, vatNotes } from './xaf';

// Findings of the review of the XAF import (B50-B57): VAT line matching, VAT without vatAmnt, more
// than one VAT code on a line, account kinds in the mapping, bank accounts from the file.

const def = (code: string) => STANDARD_VAT_CODES.find((c) => c.code === code)!;

interface Line {
  acc: string;
  cents: number;
  /** <vat> elements: VAT code id, and the VAT amount (signed) or null for no vatAmnt. */
  vat?: [string, number | null][];
}

const amount = (c: number) => `<amnt>${Math.trunc(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}</amnt><amntTp>${c < 0 ? 'C' : 'D'}</amntTp>`;
const ACCOUNTS: [string, string, 'B' | 'P', string][] = [
  ['1600', 'Crediteuren', 'B', 'BSchCreHac'],
  ['1300', 'Debiteuren', 'B', 'BVorDebHad'],
  ['1400', 'Te vorderen btw', 'B', 'BSchBepBtwVoo'],
  ['1500', 'Te betalen btw', 'B', 'BSchBepBtwAfd'],
  ['1000', 'ING NL91 ABNA 0417 1643 00', 'B', 'BLimBanRba'],
  ['1010', 'Spaarrekening', 'B', 'BLimBanRba'],
  ['4000', 'Kosten', 'P', 'WBedAlkOal'],
  ['8000', 'Omzet', 'P', 'WOmzNooNdo'],
];
const VAT_CODES = [
  ['I21', '21% btw [NL/5b]', null, '1400'],
  ['IBEUD', 'Buiten EU 21% (btw verlegd) [NL/4a, NL/5b]', '1500', '1400'],
  ['IEUD', 'Binnen EU 21% (btw verlegd) [NL/4b, NL/5b]', '1500', '1400'],
] as const;

function xaf(lines: Line[][]): string {
  const all = lines.flat();
  const deb = all.filter((l) => l.cents > 0).reduce((a, l) => a + l.cents, 0);
  const money = (c: number) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, '0')}`;
  const vat = (v: [string, number | null]) =>
    `<vat><vatID>${v[0]}</vatID><vatPerc>21.000</vatPerc>${v[1] === null ? '' : `<vatAmnt>${money(Math.abs(v[1]))}</vatAmnt><vatAmntTp>${v[1] < 0 ? 'C' : 'D'}</vatAmntTp>`}</vat>`;
  return `<auditfile xmlns="http://www.odb.belastingdienst.nl/Belastingdienst/BCPP/1.1/structures/XmlauditfileXAF_4.0">
<header><fiscalYear>2025</fiscalYear><startDate>2025-01-01</startDate><endDate>2025-12-31</endDate><curCode>EUR</curCode></header>
<company><companyName>Test</companyName>
<customersSuppliers><customerSupplier><custSupID>A</custSupID><custSupName>A</custSupName></customerSupplier></customersSuppliers>
<generalLedger>${ACCOUNTS.map(([id, d, tp, rgs]) => `<ledgerAccount><accID>${id}</accID><accDesc>${d}</accDesc><accTp>${tp}</accTp><RGScode>${rgs}</RGScode></ledgerAccount>`).join('')}</generalLedger>
<vatCodes>${VAT_CODES.map(([id, d, pay, claim]) => `<vatCode><vatID>${id}</vatID><vatDesc>${d}</vatDesc>${pay ? `<vatToPayAccID>${pay}</vatToPayAccID>` : ''}<vatToClaimAccID>${claim}</vatToClaimAccID></vatCode>`).join('')}</vatCodes>
<transactions><linesCount>${all.length}</linesCount><totalDebit>${money(deb)}</totalDebit><totalCredit>${money(deb)}</totalCredit>
<journal><jrnID>P</jrnID><desc>Purchases</desc>${lines
    .map(
      (t, i) =>
        `<transaction><nr>${i + 1}</nr><trDt>2025-02-01</trDt>${t
          .map((l, j) => `<trLine><nr>${j + 1}</nr><accID>${l.acc}</accID><desc>regel</desc>${amount(l.cents)}${l.acc === '1600' ? '<custSupID>A</custSupID>' : ''}${(l.vat ?? []).map(vat).join('')}</trLine>`)
          .join('')}</transaction>`,
    )
    .join('')}</journal></transactions></company></auditfile>`;
}

const ROLES: Record<string, SystemRole | null> = { '1600': 'creditors', '1300': 'debtors', '1400': 'vat_receivable', '1500': 'vat_payable' };
const TYPES: Record<string, AccountType> = { '1600': 'liability', '1300': 'asset', '1400': 'asset', '1500': 'liability', '1000': 'asset', '1010': 'asset', '4000': 'expense', '8000': 'revenue' };

function mapping(overrides: Partial<Record<string, AccountType>> = {}, roles: Partial<Record<string, SystemRole | null>> = {}): ImportMapping {
  const ids = ACCOUNTS.map(([id]) => id);
  return {
    accounts: new Map(ids.map((id) => [id, id])),
    targetRoles: new Map(ids.map((id) => [id, (id in roles ? roles[id] : ROLES[id]) ?? null])),
    targetTypes: new Map(ids.map((id) => [id, overrides[id] ?? TYPES[id]!])),
    vatCodes: new Map(VAT_CODES.map(([id]) => [id, def(id)])),
  };
}

/** VAT tags per line of the first transaction: [account, amount, rubric, component]. */
function tagged(lines: Line[][], m = mapping()) {
  const f = parseXaf(xaf(lines));
  const entries = buildTransactionEntries(f, m, deriveOpenItems(f, m));
  return { f, rows: entries[0]!.lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null]) };
}

describe('VAT line matching (B52, review findings 7 and 9)', () => {
  it('a VAT line changed by hand on the document is taken over, with a note', () => {
    // vatAmnt says 4,20; the document has 4,22 (more than one cent per base line off).
    const lines: Line[][] = [[{ acc: '4000', cents: 2000, vat: [['I21', 420]] }, { acc: '1400', cents: 422 }, { acc: '1600', cents: -2422 }]];
    const { f, rows } = tagged(lines);
    expect(rows).toContainEqual(['1400', 422, '5b', 'vat']);
    expect(vatNotes(f, mapping())).toEqual([expect.stringMatching(/wijkt 2 cent af/)]);
    expect(validateMapping(f, mapping())).toEqual([]);
  });

  it('the VAT of a document in two lines on the same account is tagged on both', () => {
    const lines: Line[][] = [[{ acc: '4000', cents: 10000, vat: [['I21', 2100]] }, { acc: '1400', cents: 1000 }, { acc: '1400', cents: 1100 }, { acc: '1600', cents: -12100 }]];
    const { rows } = tagged(lines);
    expect(rows.filter((r) => r[0] === '1400')).toEqual([
      ['1400', 1000, '5b', 'vat'],
      ['1400', 1100, '5b', 'vat'],
    ]);
  });

  it('a VAT line that repeats the VAT code with 0,00, as Exact writes it, is still the VAT line (B174)', () => {
    const charged: Line[][] = [[{ acc: '4000', cents: 10000, vat: [['I21', 2100]] }, { acc: '1400', cents: 2100, vat: [['I21', 0]] }, { acc: '1600', cents: -12100 }]];
    expect(validateMapping(parseXaf(xaf(charged)), mapping())).toEqual([]);
    expect(tagged(charged).rows).toEqual([['4000', 10000, null, null], ['1400', 2100, '5b', 'vat'], ['1600', -12100, null, null]]);
    // The open invoice too: the VAT line is not part of the amount without VAT.
    const f = parseXaf(xaf(charged));
    expect(deriveOpenItems(f, mapping()).items).toMatchObject([{ subtotalCents: 10000, vatCents: 2100, vatByCode: [{ vatCode: 'I21', baseCents: 10000, vatCents: 2100 }] }]);
    const reversed: Line[][] = [[{ acc: '4000', cents: 10000, vat: [['IEUD', 2100]] }, { acc: '1400', cents: 2100, vat: [['IEUD', 0]] }, { acc: '1500', cents: -2100, vat: [['IEUD', 0]] }, { acc: '1600', cents: -10000 }]];
    expect(tagged(reversed).rows).toEqual([['4000', 10000, '4b', 'base'], ['1400', 2100, '5b', 'vat'], ['1500', -2100, '4b', 'vat'], ['1600', -10000, null, null]]);
  });

  it('two reverse-charge codes on one account: an exact match is never taken by the other code', () => {
    // 4a VAT 10,00 and 4b VAT 10,01 (vatAmnt). On Te betalen btw the lines are 10,01 and 9,99: matching
    // 4a first on the first line within one cent would leave 4b without its line (or swap them).
    const lines: Line[][] = [
      [
        { acc: '4000', cents: 4762, vat: [['IBEUD', 1000]] },
        { acc: '4000', cents: 4767, vat: [['IEUD', 1001]] },
        { acc: '1400', cents: 1000 },
        { acc: '1400', cents: 1001 },
        { acc: '1500', cents: -1001 },
        { acc: '1500', cents: -999 },
        { acc: '1600', cents: -9530 },
      ],
    ];
    const { rows } = tagged(lines);
    expect(rows.filter((r) => r[0] === '1500')).toEqual([
      ['1500', -1001, '4b', 'vat'],
      ['1500', -999, '4a', 'vat'],
    ]);
    expect(rows.filter((r) => r[0] === '1400')).toEqual([
      ['1400', 1000, '5b', 'vat'],
      ['1400', 1001, '5b', 'vat'],
    ]);
  });

  it('the only VAT line on the account is not taken over when it is far off: EUR 500,00 against 2,94 is refused (X-N4, B63)', () => {
    const f = parseXaf(xaf([[{ acc: '4000', cents: 1398, vat: [['I21', 294]] }, { acc: '1400', cents: 50000 }, { acc: '1600', cents: -51398 }]]));
    expect(validateMapping(f, mapping())).toEqual([expect.objectContaining({ code: 'vat_line_deviates', message: expect.stringMatching(/EUR 500,00.*EUR 2,94/) })]);
  });

  it('a deviation up to EUR 0,50 or 5% of the VAT is still taken over with a note (X-N4, B63)', () => {
    // Expected 21,00; the line says 21,50: 50 cents is within the limit.
    const f = parseXaf(xaf([[{ acc: '4000', cents: 10000, vat: [['I21', 2100]] }, { acc: '1400', cents: 2150 }, { acc: '1600', cents: -12150 }]]));
    expect(validateMapping(f, mapping())).toEqual([]);
    expect(vatNotes(f, mapping())).toEqual([expect.stringMatching(/wijkt 50 cent af/)]);
  });

  it('refuses when the VAT is not in the transaction at all', () => {
    const f = parseXaf(xaf([[{ acc: '4000', cents: 1000, vat: [['I21', 210]] }, { acc: '1600', cents: -1000 }]]));
    expect(validateMapping(f, mapping())).toEqual([expect.objectContaining({ code: 'vat_line_not_found' })]);
  });
});

describe('XAF fields the parser no longer requires (review finding 14, B55)', () => {
  it('without vatAmnt the VAT is our rate over the base line', () => {
    const lines: Line[][] = [[{ acc: '4000', cents: 1250, vat: [['I21', null]] }, { acc: '1400', cents: 263 }, { acc: '1600', cents: -1513 }]];
    const f = parseXaf(xaf(lines));
    expect(f.transactions[0]!.lines[0]!.vat).toEqual([{ vatId: 'I21', rateBps: 2100, amountCents: null }]);
    const { rows } = tagged(lines);
    expect(rows).toContainEqual(['1400', 263, '5b', 'vat']);
  });

  it('a line with two different VAT codes is refused with a clear message', () => {
    const lines: Line[][] = [[{ acc: '4000', cents: 1000, vat: [['I21', 210], ['IEUD', 210]] }, { acc: '1400', cents: 420 }, { acc: '1500', cents: -210 }, { acc: '1600', cents: -1210 }]];
    const f = parseXaf(xaf(lines));
    expect(validateMapping(f, mapping())).toEqual([expect.objectContaining({ code: 'vat_multiple_codes' })]);
  });
});

describe('account kinds in the mapping (review finding 13, B51)', () => {
  const lines: Line[][] = [[{ acc: '4000', cents: 1000, vat: [['I21', 210]] }, { acc: '1400', cents: 210 }, { acc: '1600', cents: -1210 }]];
  const f = parseXaf(xaf(lines));

  it('a profit and loss account of the file on a balance sheet account is refused, and the reverse', () => {
    expect(validateMapping(f, mapping({ '4000': 'asset' }))).toEqual([expect.objectContaining({ code: 'account_kind', message: expect.stringMatching(/4000 is een resultaatrekening/) })]);
    expect(validateMapping(f, mapping({ '1400': 'expense' }))).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'account_kind' })]));
  });

  it('the debtors or creditors account of the file must land on Debiteuren or Crediteuren', () => {
    expect(validateMapping(f, mapping({}, { '1600': null }))).toEqual([expect.objectContaining({ code: 'control_account_role', message: expect.stringMatching(/Crediteuren/) })]);
  });

  it('the suggested kinds pass', () => {
    expect(validateMapping(f, mapping())).toEqual([]);
  });
});

describe('bank accounts in the file (review finding 12, B54)', () => {
  it('a valid IBAN in an account description is a bank account', () => {
    const f = parseXaf(xaf([[{ acc: '4000', cents: 100 }, { acc: '1000', cents: -100 }]]));
    expect(bankAccountsOf(f)).toEqual([{ accountId: '1000', iban: 'NL91ABNA0417164300', name: 'ING' }]);
  });

  it('the first bank account of the file does not get 1000 when 1000 is already a bank account here (X-N3, B64)', () => {
    const f = parseXaf(xaf([[{ acc: '4000', cents: 100 }, { acc: '1000', cents: -100 }], [{ acc: '4000', cents: 200 }, { acc: '1010', cents: -200 }]]));
    const chart = STANDARD_CHART.map((a) => (a.code === '1000' ? { ...a, bankAccount: true } : a));
    const s = suggestAccountMapping(f, chart);
    expect(s.get('1000')).toEqual({ kind: 'new', code: '1010', name: 'ING NL91 ABNA 0417 1643 00', type: 'asset' });
    expect(s.get('1010')).toEqual({ kind: 'new', code: '1020', name: 'Spaarrekening', type: 'asset' });
    // Without an existing bank account the first one still gets 1000.
    expect(suggestAccountMapping(f, STANDARD_CHART).get('1000')).toEqual({ kind: 'existing', code: '1000' });
  });

  it('checks the IBAN', () => {
    expect(isValidIban('NL91ABNA0417164300')).toBe(true);
    expect(isValidIban('NL92ABNA0417164300')).toBe(false);
    expect(isValidIban('ABC')).toBe(false);
  });

  it('the anonymised fixture has three bank accounts', async () => {
    const { default: raw } = await import('../../tests/fixtures/xaf/auditfile-4.0.xaf?raw');
    expect(bankAccountsOf(parseXaf(raw)).map((b) => b.name)).toEqual(['ING', 'Rabobank', 'bunq']);
  });
});

describe('broken input stays refused', () => {
  it('an unbalanced transaction', () => {
    expect(() => parseXaf(xaf([[{ acc: '4000', cents: 100 }, { acc: '1600', cents: -99 }]]))).toThrow(XafError);
  });
});
