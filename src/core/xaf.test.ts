import { describe, expect, it } from 'vitest';
import xaf32 from '../../tests/fixtures/xaf/auditfile-3.2.xaf?raw';
import xaf40 from '../../tests/fixtures/xaf/auditfile-4.0.xaf?raw';
import verwacht from '../../tests/fixtures/xaf/verwacht.json';
import { type AccountType, STANDARD_CHART, STANDARD_VAT_CODES, type SystemRole } from './seed-data';
import { sumByRubric } from './vat-report';
import {
  type ImportEntry,
  type ImportMapping,
  type XafFile,
  XafError,
  accountBalances,
  buildOpeningEntry,
  buildTransactionEntries,
  deriveOpenItems,
  missingOpeningBalance,
  movesResultOfEarlierYears,
  parseXaf,
  parseXafAmount,
  suggestAccountMapping,
  suggestVatCodeMapping,
  usedAccountIds,
  validateMapping,
} from './xaf';
import { type MiniTx, miniXaf as yearFile } from '../../tests/helpers/mini-xaf';

// PLAN.md fase 6: the XAF import. The auditfiles in tests/fixtures/xaf have the structure of a Moneybird
// export with invented figures; verwacht.json holds the Moneybird reports that belong to them, calculated
// outside src/core (scripts/invent-xaf.ts).

const vatDef = (code: string) => STANDARD_VAT_CODES.find((c) => c.code === code)!;

/** The suggested mapping, with chart codes as target keys. */
function suggestedMapping(file: XafFile): ImportMapping {
  const suggestion = suggestAccountMapping(file, STANDARD_CHART);
  const targetRoles = new Map<string, SystemRole | null>(STANDARD_CHART.map((a) => [a.code, a.systemRole]));
  const targetTypes = new Map<string, AccountType>(STANDARD_CHART.map((a) => [a.code, a.type]));
  const accounts = new Map<string, string>();
  for (const [id, s] of suggestion) {
    accounts.set(id, s.code);
    if (s.kind === 'new') {
      targetRoles.set(s.code, null);
      targetTypes.set(s.code, s.type);
    }
  }
  const vat = suggestVatCodeMapping(file, STANDARD_VAT_CODES);
  return { accounts, targetRoles, targetTypes, vatCodes: new Map([...vat].map(([id, code]) => [id, vatDef(code!)])) };
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe('parseXaf on the anonymised Moneybird auditfiles', () => {
  const f40 = parseXaf(xaf40);
  const f32 = parseXaf(xaf32);

  it('reads both versions with the counts of PLAN.md 2', () => {
    for (const [f, version] of [[f40, '4.0'], [f32, '3.2']] as const) {
      expect(f.version).toBe(version);
      expect(f.header).toMatchObject({ fiscalYear: 2025, startDate: '2025-01-01', endDate: '2025-12-31', currency: 'EUR' });
      expect(f.accounts).toHaveLength(50);
      expect(f.opening?.lines).toHaveLength(34);
      expect(f.transactions).toHaveLength(120);
      expect(f.journals).toHaveLength(5);
      expect(f.vatCodes).toHaveLength(4);
      expect(f.customersSuppliers).toHaveLength(13);
      expect(sum(f.transactions.map((t) => t.lines.length))).toBe(285);
    }
  });

  it('3.2 and 4.0 hold the same bookkeeping (RGS from RGScode or leadReference)', () => {
    const strip = (f: XafFile) => ({
      accounts: f.accounts.map((a) => [a.id, a.kind, a.rgsCode]),
      vat: f.vatCodes.map((v) => [v.id, v.rubrics, v.payAccountId, v.claimAccountId]),
      opening: f.opening?.lines.map((l) => [l.accountId, l.amountCents]),
      transactions: f.transactions.map((t) => [t.journalId, t.nr, t.date, t.lines.map((l) => [l.accountId, l.amountCents, l.custSupId, l.vat])]),
    });
    expect(strip(f32)).toEqual(strip(f40));
    expect(f40.accounts.find((a) => a.id === '13011')?.rgsCode).toBe('BVorDebHad');
  });

  it('balances per account equal the Moneybird kolommenbalans', () => {
    const balances = accountBalances(f40);
    for (const row of verwacht.kolommenbalans.rekeningen) {
      const b = balances.get(row.code)!;
      expect({ code: row.code, opening: b.openingCents, debit: b.debitCents, credit: b.creditCents, closing: b.closingCents }).toEqual({
        code: row.code,
        opening: row.beginbalansCents,
        debit: row.debetCents,
        credit: row.creditCents,
        closing: row.saldoCents,
      });
    }
    expect(sum([...balances.values()].map((b) => b.debitCents))).toBe(verwacht.kolommenbalans.totaalDebetCents);
    expect(sum([...balances.values()].map((b) => b.creditCents))).toBe(verwacht.kolommenbalans.totaalCreditCents);
    // Accounts the report does not list have no balance and no movements.
    const listed = new Set(verwacht.kolommenbalans.rekeningen.map((r) => r.code));
    for (const b of balances.values()) if (!listed.has(b.accountId)) expect([b.openingCents, b.debitCents, b.creditCents]).toEqual([0, 0, 0]);
  });

  it('turns debit and credit into signed cents', () => {
    expect(parseXafAmount('1249.95', 'x')).toBe(124995);
    expect(parseXafAmount('0.1', 'x')).toBe(10);
    expect(parseXafAmount('12', 'x')).toBe(1200);
    expect(parseXafAmount('7.5000', 'x')).toBe(750);
    expect(() => parseXafAmount('7.505', 'x')).toThrow(XafError);
    expect(() => parseXafAmount('1,50', 'x')).toThrow(XafError);
    const t = f40.transactions.find((x) => x.lines.some((l) => l.vat.length > 0 && l.accountId === '81180.01'))!;
    const revenue = t.lines.find((l) => l.accountId === '81180.01')!;
    expect(revenue.amountCents).toBeLessThan(0);
    expect(revenue.vat[0]!.amountCents).toBeLessThan(0);
    expect(revenue.vat[0]!.rateBps).toBe(2100);
  });
});

describe('broken auditfiles import nothing', () => {
  const firstLine = /(<trLine>\s*<nr>1<\/nr>\s*<accID>10201\.01<\/accID>[\s\S]*?<amnt>)50\.38(<\/amnt>)/;
  const cases: [string, (s: string) => string, RegExp][] = [
    ['an unbalanced transaction', (s) => s.replace(firstLine, '$150.39$2'), /niet in evenwicht/],
    ['a line count that does not match the header', (s) => s.replace(/(<transactions>\s*<linesCount>)285/, '$1284'), /linesCount/],
    ['a total that does not match the header', (s) => s.replace(/(<transactions>\s*<linesCount>285<\/linesCount>\s*<totalDebit>)16940\.75/, '$116940.76'), /totalDebit/],
    ['an unbalanced opening balance', (s) => s.replace(/(<obLine>\s*<nr>1<\/nr>\s*<accID>2205\.02<\/accID>\s*<amnt>)55\.54/, '$155.55'), /beginbalans/],
    ['an unknown account', (s) => s.replace(/(<trLine>\s*<nr>2<\/nr>\s*<accID>)46140(<\/accID>)/, '$199999$2'), /onbekende grootboekrekening 99999/],
    ['an unknown relation', (s) => s.replace(/(<custSupID>)(\d+)(<\/custSupID>\s*<\/trLine>)/, '$1777$3'), /onbekende relatie 777/],
    ['an unknown VAT code', (s) => s.replace(/(<vat>\s*<vatID>)BTW\d(<\/vatID>)/, '$1BTW9$2'), /onbekende btw-code BTW9/],
    ['a date outside the fiscal year', (s) => s.replace(/<trDt>2025-01-20<\/trDt>/, '<trDt>2026-01-20</trDt>'), /buiten het boekjaar/],
    ['another currency', (s) => s.replace('<curCode>EUR</curCode>', '<curCode>USD</curCode>'), /euro/],
    ['another version', (s) => s.replace('XmlauditfileXAF_4.0', 'XmlauditfileXAF_3.1'), /3\.2 en 4\.0/],
    ['a DOCTYPE (no external entities)', (s) => `<!DOCTYPE auditfile [<!ENTITY x SYSTEM "file:///etc/passwd">]>\n${s}`, /Ongeldige XML/],
    ['malformed XML', (s) => s.slice(0, -40), /Ongeldige XML/],
    ['debit/credit other than D or C', (s) => s.replace(/(<amntTp>)C(<\/amntTp>)/, '$1X$2'), /amntTp/],
  ];
  it.each(cases)('rejects %s', (_name, mutate, message) => {
    const broken = mutate(xaf40);
    expect(broken).not.toBe(xaf40);
    expect(() => parseXaf(broken)).toThrow(XafError);
    expect(() => parseXaf(broken)).toThrow(message);
  });

  it('rejects something that is not an auditfile', () => {
    expect(() => parseXaf('<Document><x/></Document>')).toThrow(/geen auditfile/);
    expect(() => parseXaf(new Uint8Array([0xff, 0xfe, 0x00]))).toThrow(XafError);
  });

  it('reads bytes in UTF-8 and in the declared ISO-8859-1', () => {
    const latin = xaf40.replace('<auditfile', '<?xml version="1.0" encoding="ISO-8859-1"?>\n<auditfile').replace('Voorbeeld Eenmanszaak', 'Café Eenmanszaak');
    const bytes = Uint8Array.from([...latin].map((ch) => ch.charCodeAt(0)));
    expect(parseXaf(bytes).company.name).toBe('Café Eenmanszaak');
    expect(parseXaf(new TextEncoder().encode(xaf40)).transactions).toHaveLength(120);
  });
});

describe('mapping suggestions', () => {
  const f = parseXaf(xaf40);

  it('maps the Moneybird accounts onto the standard chart by RGS code and name', () => {
    const s = suggestAccountMapping(f, STANDARD_CHART);
    const target = (id: string) => {
      const x = s.get(id)!;
      return x.kind === 'existing' ? x.code : `new ${x.code} ${x.type}`;
    };
    expect(Object.fromEntries([...s.keys()].map((id) => [id, target(id)]))).toEqual({
      '2201.01': '0100',
      '2205.01': '0110',
      '2205.02': '0110',
      '13011': '1100',
      '10201.01': '1000',
      '10201.02': 'new 1010 asset',
      '10201.03': 'new 1020 asset',
      '10510.02': '1090',
      '10510.04': '1990',
      '5501': '0500',
      '9999': '0500',
      '5503': '0510',
      '5519.02': '0520',
      '5519.01': '0530',
      '16221.01': '1550',
      '16221.03': '1500',
      '16221.04': '1400',
      '16011': '1600',
      '81180.01': '8000',
      '43225.01': '4800',
      '43225.02': '4800',
      '46140': '4500',
      '46150': '4210',
      '46415': '4520',
      '46425': '4930',
      '46801.01': '4900',
      '46801.02': '4900',
    });
    // Only used accounts: no suggestion for accounts without balance or movements.
    expect([...s.keys()].sort()).toEqual([...usedAccountIds(f)].sort());
  });

  it('puts every private RGS code on the private account it belongs to', () => {
    const on5503 = (rgsCode: string) => suggestAccountMapping({ ...f, accounts: f.accounts.map((a) => (a.id === '5503' ? { ...a, description: 'Rekening eigenaar', rgsCode } : a)) }, STANDARD_CHART).get('5503');
    const codes = { BEivKapOnd: '0500', BEivKapPrs: '0510', BEivKapPrsOps: '0510', BEivKapPoc: '0520', BEivKapPng: '0520', BEivKapPro: '0520', BEivKapProOvp: '0520', BEivKapPbe: '0530', BEivKapPpr: '0530', BEivKapProPri: '0530' };
    for (const [rgs, code] of Object.entries(codes)) expect([rgs, on5503(rgs)]).toEqual([rgs, { kind: 'existing', code }]);
  });

  it('suggests new accounts when the chart has no match, with a free code', () => {
    // A broader RGS group when the specific account is missing: Software (WBedKanKoa) to Kantoorkosten.
    expect(suggestAccountMapping(f, STANDARD_CHART.filter((a) => a.code !== '4210')).get('46150')).toEqual({ kind: 'existing', code: '4200' });
    const noExpenses = STANDARD_CHART.filter((a) => a.type !== 'expense');
    expect(suggestAccountMapping(f, noExpenses).get('46150')).toEqual({ kind: 'new', code: '46150', name: 'Software', type: 'expense' });
    const crowded = suggestAccountMapping(f, [...noExpenses, { code: '46150', name: 'Bezet', type: 'revenue', systemRole: null }]);
    expect(crowded.get('46150')).toMatchObject({ kind: 'new', code: 'X001', type: 'expense' });
  });

  it('maps the VAT codes by their rubrics and rate', () => {
    const s = suggestVatCodeMapping(f, STANDARD_VAT_CODES);
    const byRubrics = Object.fromEntries(f.vatCodes.map((v) => [v.rubrics.join('+'), s.get(v.id)]));
    expect(byRubrics).toEqual({ '1a': 'V21', '5b': 'I21', '4b+5b': 'IEUD', '4a+5b': 'IBEUD' });
  });

  it('reports what is not mapped, and VAT on an account that is not a VAT account', () => {
    const m = suggestedMapping(f);
    expect(validateMapping(f, m)).toEqual([]);
    const accounts = new Map(m.accounts);
    accounts.delete('46150');
    const vatCodes = new Map(m.vatCodes);
    vatCodes.delete(f.vatCodes[0]!.id);
    expect(validateMapping(f, { ...m, accounts, vatCodes }).map((p) => p.code).sort()).toEqual(['account_unmapped', 'vat_code_unmapped']);
    const wrongVatAccount = new Map(m.accounts).set('16221.04', '1190');
    expect(validateMapping(f, { ...m, accounts: wrongVatAccount }).map((p) => p.code)).toEqual(['vat_account_role']);
  });
});

describe('a large file of our own', () => {
  /** 5000 accounts that are not in the chart, each with the opposite in a year closing that must not count. */
  const file = (repeated: number) => {
    const ids = Array.from({ length: 5000 }, (_, i) => `Z${i}`);
    const lines = ids.map((accountId, i) => ({ accountId, amountCents: i % 2 ? 100 : -100 }));
    return {
      header: { softwareDesc: 'Daelder' },
      accounts: ids.map((id) => ({ id, description: `Rekening ${id}`, kind: 'balance', rgsCode: null })),
      opening: { lines },
      transactions: [
        ...Array.from({ length: repeated }, () => ({ journalId: 'MEMORIAAL', lines })),
        ...Array.from({ length: repeated }, () => ({ journalId: 'JAARAFSLUITING', lines: lines.map((l) => ({ ...l, amountCents: -2 * l.amountCents })) })),
      ],
    } as unknown as XafFile;
  };

  it('adds up every account once, without the year closing', () => {
    const f = file(60);
    const started = performance.now();
    const s = suggestAccountMapping(f, STANDARD_CHART);
    expect(performance.now() - started).toBeLessThan(2000);
    expect([s.get('Z0'), s.get('Z1')]).toMatchObject([{ kind: 'new', type: 'liability' }, { kind: 'new', type: 'asset' }]);
  });
});

describe('journal entries and open items from the auditfile', () => {
  const f = parseXaf(xaf40);
  const m = suggestedMapping(f);
  const open = deriveOpenItems(f, m);
  const opening = buildOpeningEntry(f, m, open)!;
  const entries = buildTransactionEntries(f, m, open);
  const all: ImportEntry[] = [opening, ...entries];
  const lines = all.flatMap((e) => e.lines);

  it('makes one balanced opening entry and one entry per transaction', () => {
    expect(opening.kind).toBe('opening_balance');
    expect(opening.date).toBe('2025-01-01');
    expect(sum(opening.lines.map((l) => l.amountCents))).toBe(0);
    expect(opening.lines.every((l) => l.amountCents !== 0)).toBe(true);
    expect(entries).toHaveLength(120);
    for (const e of entries) expect(sum(e.lines.map((l) => l.amountCents))).toBe(0);
  });

  it('per target account the entries add up to the Moneybird kolommenbalans', () => {
    const expected = new Map<string, { opening: number; debit: number; credit: number }>();
    for (const r of verwacht.kolommenbalans.rekeningen) {
      const target = m.accounts.get(r.code);
      if (!target) {
        expect([r.beginbalansCents, r.debetCents, r.creditCents]).toEqual([0, 0, 0]);
        continue;
      }
      const e = expected.get(target) ?? { opening: 0, debit: 0, credit: 0 };
      e.opening += r.beginbalansCents;
      e.debit += r.debetCents;
      e.credit += r.creditCents;
      expected.set(target, e);
    }
    const actual = new Map<string, { opening: number; debit: number; credit: number }>();
    for (const e of all) {
      for (const l of e.lines) {
        const a = actual.get(l.accountId) ?? { opening: 0, debit: 0, credit: 0 };
        if (e.kind === 'opening_balance') a.opening += l.amountCents;
        else if (l.amountCents > 0) a.debit += l.amountCents;
        else a.credit -= l.amountCents;
        actual.set(l.accountId, a);
      }
    }
    expect(Object.fromEntries(actual)).toEqual(Object.fromEntries([...expected].filter(([, v]) => v.opening || v.debit || v.credit)));
  });

  it('the VAT rubrics equal the Moneybird btw-overzicht', () => {
    const t = sumByRubric(lines);
    const row = (rubrics: string) => verwacht.btwOverzicht.find((r) => r.rubrieken.join('+') === rubrics)!;
    expect(t.rubrics['1a']).toEqual({ baseCents: row('1a').grondslagCents, vatCents: row('1a').btwCents });
    expect(t.rubrics['4b'].baseCents).toBe(row('4b+5b').grondslagCents);
    expect(t.rubrics['4a'].baseCents).toBe(row('4a+5b').grondslagCents);
    // Purchase invoices with 21%: base and VAT of the lines with I21.
    const i21 = lines.filter((l) => l.vatCode === 'I21');
    expect(sum(i21.filter((l) => !l.vatComponent).map((l) => l.amountCents))).toBe(row('5b').grondslagCents);
    expect(sum(i21.filter((l) => l.vatComponent === 'vat').map((l) => l.amountCents))).toBe(row('5b').btwCents);
    // Moneybird shows no VAT for reverse charge (none on the invoice); 5b and the VAT due follow from
    // the VAT accounts in the kolommenbalans: debit of Te vorderen btw, credit of Te betalen btw.
    const kb = (code: string) => verwacht.kolommenbalans.rekeningen.find((r) => r.code === code)!;
    expect(t.input5bCents).toBe(kb('16221.04').debetCents);
    expect(t.due5aCents).toBe(kb('16221.03').creditCents);
  });

  it('open creditors at year end: per document, plus the unpaid part of the opening balance', () => {
    expect(open.unallocated).toEqual([]);
    expect(open.items.filter((i) => i.side === 'debtors')).toEqual([]);
    const creditors = open.items.filter((i) => i.side === 'creditors');
    const closing = verwacht.kolommenbalans.rekeningen.find((r) => r.code === '16011')!.saldoCents;
    expect(sum(creditors.map((i) => i.openCents))).toBe(closing);
    expect(creditors.map((i) => [i.date, i.openCents, i.subtotalCents, i.vatCents, i.contactRef === null])).toEqual([
      ['2025-01-01', -8467, 25856, 0, true],
      ['2025-12-24', -1819, 1503, 316, false],
      ['2025-12-26', -154045, 154045, 0, false],
      ['2025-12-31', -7961, 6579, 1382, false],
    ]);
    // The lines that carry an open item add up to what is open.
    for (const i of open.items) expect(sum(lines.filter((l) => l.openItemRef === i.ref).map((l) => l.amountCents))).toBe(i.openCents);
    expect(lines.filter((l) => l.openItemRef).every((l) => m.targetRoles.get(l.accountId) === 'creditors')).toBe(true);
  });
});

// ===== Small hand-made auditfiles for the allocation rules =====

interface Tx {
  date: string;
  lines: [account: string, cents: number, custSup?: string][];
}

function miniXaf(opts: { opening?: [string, number][]; txs: Tx[] }): string {
  const amount = (c: number) => `<amnt>${Math.trunc(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}</amnt><amntTp>${c < 0 ? 'C' : 'D'}</amntTp>`;
  const all = opts.txs.flatMap((t) => t.lines.map((l) => l[1]));
  const deb = sum(all.filter((c) => c > 0));
  const money = (c: number) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, '0')}`;
  const accounts = [
    ['1300', 'Debiteuren', 'B', 'BVorDebHad'],
    ['1600', 'Crediteuren', 'B', 'BSchCreHac'],
    ['1000', 'Bank', 'B', 'BLimBanRba'],
    ['0500', 'Kapitaal', 'B', 'BEivKapOnd'],
    ['8000', 'Omzet', 'P', 'WOmzNooNdo'],
    ['4000', 'Kosten', 'P', 'WBedAlkOal'],
  ];
  return `<auditfile xmlns="http://www.odb.belastingdienst.nl/Belastingdienst/BCPP/1.1/structures/XmlauditfileXAF_4.0">
<header><fiscalYear>2025</fiscalYear><startDate>2025-01-01</startDate><endDate>2025-12-31</endDate><curCode>EUR</curCode></header>
<company><companyName>Test</companyName>
<customersSuppliers><customerSupplier><custSupID>A</custSupID><custSupName>A</custSupName></customerSupplier><customerSupplier><custSupID>B</custSupID><custSupName>B</custSupName></customerSupplier></customersSuppliers>
<generalLedger>${accounts.map(([id, d, tp, rgs]) => `<ledgerAccount><accID>${id}</accID><accDesc>${d}</accDesc><accTp>${tp}</accTp><RGScode>${rgs}</RGScode></ledgerAccount>`).join('')}</generalLedger>
${opts.opening ? `<openingBalance>${opts.opening.map(([a, c], i) => `<obLine><nr>${i + 1}</nr><accID>${a}</accID>${amount(c)}</obLine>`).join('')}</openingBalance>` : ''}
<transactions><linesCount>${all.length}</linesCount><totalDebit>${money(deb)}</totalDebit><totalCredit>${money(deb)}</totalCredit>
<journal><jrnID>M</jrnID><desc>Memo</desc>${opts.txs
    .map((t, i) => `<transaction><nr>${i + 1}</nr><trDt>${t.date}</trDt>${t.lines.map((l, j) => `<trLine><nr>${j + 1}</nr><accID>${l[0]}</accID><desc>doc ${i + 1}</desc>${amount(l[1])}${l[2] ? `<custSupID>${l[2]}</custSupID>` : ''}</trLine>`).join('')}</transaction>`)
    .join('')}</journal></transactions></company></auditfile>`;
}

describe('open item allocation rules', () => {
  const mapping = (f: XafFile): ImportMapping => ({
    accounts: new Map(f.accounts.map((a) => [a.id, a.id])),
    targetRoles: new Map<string, SystemRole | null>([['1300', 'debtors'], ['1600', 'creditors']]),
    targetTypes: new Map<string, AccountType>(f.accounts.map((a) => [a.id, a.kind === 'profit_loss' ? 'revenue' : 'asset'])),
    vatCodes: new Map(),
  });
  const invoice = (date: string, cents: number, who = 'A'): Tx => ({ date, lines: [['1300', cents, who], ['8000', -cents]] });
  const payment = (date: string, cents: number, who = 'A'): Tx => ({ date, lines: [['1000', cents], ['1300', -cents, who]] });
  const openOf = (opts: Parameters<typeof miniXaf>[0]) => {
    const f = parseXaf(miniXaf(opts));
    return deriveOpenItems(f, mapping(f));
  };

  it('a partial payment leaves the rest of the oldest invoice open', () => {
    const r = openOf({ txs: [invoice('2025-01-10', 10000), invoice('2025-02-10', 5000), payment('2025-03-01', 12000)] });
    expect(r.items.map((i) => [i.number, i.openCents])).toEqual([['doc 2', 3000]]);
  });

  it('a payment of exactly the amount of a later invoice pays that one', () => {
    const r = openOf({ txs: [invoice('2025-01-10', 10000), invoice('2025-02-10', 5000), payment('2025-03-01', 5000)] });
    expect(r.items.map((i) => [i.number, i.openCents])).toEqual([['doc 1', 10000]]);
  });

  it('a payment without an earlier invoice of the relation pays the opening balance', () => {
    const r = openOf({ opening: [['1300', 8000], ['0500', -8000]], txs: [payment('2025-01-05', 8000), invoice('2025-06-01', 3000)] });
    expect(r.items.map((i) => [i.number, i.openCents, i.contactRef])).toEqual([['doc 2', 3000, 'A']]);
  });

  it('a prepayment pays a later invoice of the same relation, not one of another relation', () => {
    const r = openOf({ txs: [payment('2025-01-05', 7000, 'B'), invoice('2025-01-10', 5000, 'A'), invoice('2025-01-20', 9000, 'B')] });
    expect(r.items.map((i) => [i.number, i.openCents, i.contactRef])).toEqual([
      ['doc 2', 5000, 'A'],
      ['doc 3', 2000, 'B'],
    ]);
    expect(r.unallocated).toEqual([]);
  });

  it('an overpayment beyond everything stays unallocated', () => {
    const r = openOf({ txs: [invoice('2025-01-10', 5000), payment('2025-02-01', 6000)] });
    expect(r.items).toEqual([]);
    expect(r.unallocated).toEqual([{ side: 'debtors', contactRef: 'A', amountCents: -1000 }]);
  });

  // Review finding 5 (B50): an exact amount pays the oldest earlier document, else the nearest later one.
  // A subscription whose earlier invoice is in the opening balance (no relation in an auditfile) cannot
  // be told apart from a card payment ahead of its invoice, which the real export has; accepted
  // limitation: the totals hold, the preview shows the open items, and a memoriaal can move a payment.
  it('known limitation: a payment ahead of the next invoice of its amount pays that invoice, the opening balance stays open', () => {
    const creditorsOpening: [string, number][] = [['0500', 2420], ['1600', -2420]];
    const sub = (date: string): Tx => ({ date, lines: [['4000', 2420], ['1600', -2420, 'A']] });
    const paid = (date: string): Tx => ({ date, lines: [['1600', 2420, 'A'], ['1000', -2420]] });
    const r = openOf({ opening: creditorsOpening, txs: [paid('2025-01-05'), sub('2025-01-20'), paid('2025-02-05'), sub('2025-02-20'), paid('2025-03-05'), sub('2025-03-20')] });
    expect(r.items.map((i) => [i.date, i.openCents, i.contactRef])).toEqual([['2025-01-01', -2420, null]]);
    expect(sum(r.items.map((i) => i.openCents))).toBe(-2420);
  });

  it('invoices on the 1st paid on the 28th leave the last invoice open', () => {
    const txs = ['01', '02', '03'].flatMap((m) => [invoice(`2025-${m}-01`, 5000), ...(m === '03' ? [] : [payment(`2025-${m}-28`, 5000)])]);
    const r = openOf({ txs });
    expect(r.items.map((i) => [i.date, i.openCents])).toEqual([['2025-03-01', 5000]]);
  });

  it('a payment a few days before a receipt of exactly its amount pays that receipt', () => {
    const r = openOf({ opening: [['1300', 5000], ['0500', -5000]], txs: [payment('2025-04-01', 2500), invoice('2025-04-03', 2500)] });
    expect(r.items.map((i) => [i.number, i.openCents, i.contactRef])).toEqual([['Beginbalans 2025', 5000, null]]);
  });

  // Review finding 10 (B53): a debit opening balance on creditors is not a (negative) document.
  it('an opening balance on the wrong side stays unallocated and the later invoices stay open', () => {
    const r = openOf({ opening: [['1600', 3000], ['0500', -3000]], txs: [{ date: '2025-02-01', lines: [['4000', 5000], ['1600', -5000, 'A']] }] });
    expect(r.items.map((i) => [i.date, i.openCents, i.contactRef])).toEqual([['2025-02-01', -5000, 'A']]);
    expect(r.unallocated).toEqual([{ side: 'creditors', contactRef: null, amountCents: 3000 }]);
    const debtors = openOf({ opening: [['1300', -3000], ['0500', 3000]], txs: [invoice('2025-02-01', 4000)] });
    expect(debtors.items.map((i) => [i.date, i.openCents])).toEqual([['2025-02-01', 4000]]);
    expect(debtors.unallocated).toEqual([{ side: 'debtors', contactRef: null, amountCents: -3000 }]);
  });

  it('splits a payment line over the open items it pays', () => {
    const f = parseXaf(miniXaf({ txs: [invoice('2025-01-10', 10000), invoice('2025-02-10', 5000), payment('2025-03-01', 12000)] }));
    const m = mapping(f);
    const r = deriveOpenItems(f, m);
    const pay = buildTransactionEntries(f, m, r)[2]!;
    expect(pay.lines.filter((l) => l.accountId === '1300').map((l) => [l.amountCents, l.openItemRef])).toEqual([
      [-2000, 'tx:1:0'],
      [-10000, null],
    ]);
  });
});

describe('result of an earlier year that the file itself takes off (B79)', () => {
  type Lines = [string, number][];
  const moves = (opening: Lines, txs: { date: string; lines: Lines }[], startDate?: string) => movesResultOfEarlierYears(parseXaf(yearFile({ opening, txs, startDate })), (id) => id === '0500');
  const old: Lines = [['1300', 1000], ['8000', -1000]];

  it('sees an entry that moves it to equity, and a closing', () => {
    expect(moves(old, [{ date: '2025-05-20', lines: [['8000', 1000], ['0500', -1000]] }])).toBe(true);
    expect(moves(old, [{ date: '2025-12-31', lines: [['8000', 1000], ['1300', -1000]] }])).toBe(true);
  });

  it('sees it per account, as one amount, and through an account that is no equity', () => {
    const both: Lines = [['1300', 800], ['8000', -1000], ['4000', 200]];
    expect(moves(both, [{ date: '2025-05-20', lines: [['8000', 1000], ['4000', -200], ['0500', -800]] }])).toBe(true);
    expect(moves(both, [{ date: '2025-05-20', lines: [['8000', 1000], ['0500', -1000]] }])).toBe(true);
    expect(moves(both, [{ date: '2025-05-20', lines: [['8000', 800], ['0500', -800]] }])).toBe(true);
    expect(moves(both, [{ date: '2025-05-20', lines: [['8000', 1000], ['4000', -200], ['1600', -800]] }])).toBe(true);
  });

  it('is quiet when the profit of the year is right', () => {
    const toEquity = { date: '2025-05-20', lines: [['8000', 1000], ['0500', -1000]] as Lines };
    expect(moves(old, [])).toBe(false);
    // A credit note, more revenue, and private use of costs do not move the old result.
    expect(moves(old, [{ date: '2025-05-20', lines: [['8000', 400], ['1300', -400]] }])).toBe(false);
    expect(moves(old, [{ date: '2025-05-20', lines: [['8000', -400], ['0500', 400]] }, { date: '2025-06-01', lines: [['4000', -100], ['0500', 100]] }])).toBe(false);
    // Private use and a private deposit booked as revenue, on accounts that do have an old amount.
    const both: Lines = [['1300', 800], ['8000', -1000], ['4000', 200]];
    expect(moves(both, [{ date: '2025-05-20', lines: [['4000', -1], ['0500', 1]] }, { date: '2025-06-01', lines: [['8000', 300], ['0500', -300]] }])).toBe(false);
    // Nothing old in the opening balance, or an opening balance during the year, which counts in that year.
    expect(moves([['1300', 1000], ['0500', -1000]], [toEquity])).toBe(false);
    expect(moves(old, [toEquity], '2025-04-01')).toBe(false);
  });
});

describe('an auditfile without an opening balance (B248)', () => {
  const sale: MiniTx = { date: '2024-05-20', lines: [['1300', 1000], ['8000', -1000]] };
  const missing = (opening?: [string, number][], txs: MiniTx[] = [sale]) => missingOpeningBalance(parseXaf(yearFile({ year: 2024, opening, txs })));
  const confirmation = 'Aan het begin van boekjaar 2024 stond er niets op de balans, of de beginbalans staat als gewone boeking in dit bestand.';

  it('sees a file that has none, and says what that means and what to do', () => {
    expect(missing()).toEqual({
      warning: 'In deze auditfile staat geen beginbalans. Staat die er ook niet als gewone boeking in, dan beginnen na de import alle saldi op de balans op nul, ook die van de bank, debiteuren, crediteuren en het eigen vermogen. Dat klopt alleen als er aan het begin van boekjaar 2024 niets op de balans stond, bijvoorbeeld omdat je in dat jaar bent begonnen. Bestond je onderneming of organisatie al eerder, exporteer de auditfile dan opnieuw uit je vorige pakket, met de beginbalans erbij.',
      confirmation,
      refusal: `In deze auditfile staat geen beginbalans. Vink eerst aan: "${confirmation}" Bestond je onderneming of organisatie al eerder, exporteer de auditfile dan opnieuw uit je vorige pakket, met de beginbalans erbij.`,
      afterImport: 'In deze auditfile staat geen beginbalans. Stond die er ook niet als gewone boeking in, dan zijn alle saldi op de balans op nul begonnen, ook die van de bank, debiteuren, crediteuren en het eigen vermogen. Dat klopt alleen als er aan het begin van boekjaar 2024 niets op de balans stond, bijvoorbeeld omdat je in dat jaar bent begonnen. De import is niet ongedaan te maken. Ontbreekt er een saldo, dan kun je dat alleen nog met een memoriaalboeking toevoegen, en bij een bankrekening kan dat niet.',
    });
    expect(missingOpeningBalance(parseXaf(yearFile({ year: 2025, txs: [{ ...sale, date: '2025-05-20' }] })))!.warning).toContain('van boekjaar 2025');
  });

  it('counts an opening balance without a balance as none', () => {
    const zero = 'De beginbalans in deze auditfile heeft op geen enkele balansrekening een saldo';
    expect(missing([])!.warning).toMatch(/^In deze auditfile staat geen beginbalans\. /);
    expect(missing([['1300', 0], ['0500', 0]])!.warning.startsWith(zero)).toBe(true);
    // Lines that cancel out on the same account.
    expect(missing([['1300', 500], ['1300', -500]])!.refusal.startsWith(zero)).toBe(true);
    // Only revenue and costs: there was an earlier year, and what is confirmed is still true or false for it.
    const old = missing([['8000', -500], ['4000', 500]])!;
    expect(old.afterImport.startsWith(zero)).toBe(true);
    expect(old.refusal).toContain(`Vink eerst aan: "${confirmation}"`);
    expect(old.confirmation).toBe(confirmation);
  });

  it('is quiet about a real opening balance, also when one account is zero', () => {
    expect(missing([['1300', 500], ['0500', -500]])).toBeNull();
    expect(missing([['1300', 500], ['0500', -500], ['1600', 0]])).toBeNull();
    expect(missing([['1300', 500], ['8000', -500]])).toBeNull();
    expect(missingOpeningBalance(parseXaf(xaf40))).toBeNull();
    expect(missingOpeningBalance(parseXaf(xaf32))).toBeNull();
  });

  it('knows an opening balance that is booked as an entry, in a journal of type O or in period 0', () => {
    const day = '2024-01-01';
    const lines: MiniTx['lines'] = [['1300', 500], ['0500', -500]];
    expect(missing(undefined, [{ date: day, lines, journalType: 'O' }, sale])).toBeNull();
    expect(missing(undefined, [{ date: day, lines, journalType: 'M', period: 0 }, sale])).toBeNull();
    // Also next to an empty element.
    expect(missing([['1300', 0]], [{ date: day, lines, journalType: 'O' }, sale])).toBeNull();
    // An ordinary entry on the first day says nothing.
    expect(missing(undefined, [{ date: day, lines, journalType: 'M', period: 1 }, sale])).not.toBeNull();
  });

  it('does not take other entries in such a journal or period for an opening balance', () => {
    const lines: MiniTx['lines'] = [['1300', 500], ['0500', -500]];
    // Later in the year.
    expect(missing(undefined, [{ date: '2024-12-31', lines, journalType: 'O' }, sale])).not.toBeNull();
    expect(missing(undefined, [{ date: '2024-05-20', lines, period: 0 }, { ...sale, period: 5 }])).not.toBeNull();
    // A file in which every entry has period 0.
    expect(missing(undefined, [{ date: '2024-01-01', lines, period: 0 }, { ...sale, period: 0 }])).not.toBeNull();
  });

  it('counts such entries without a balance as none', () => {
    const day = '2024-01-01';
    const zero = /^De beginbalans in deze auditfile heeft op geen enkele balansrekening een saldo\./;
    expect(missing(undefined, [{ date: day, lines: [['4000', 500], ['8000', -500]], journalType: 'O' }, sale])!.warning).toMatch(zero);
    // Taken back in the same journal.
    expect(missing(undefined, [{ date: day, lines: [['1300', 500], ['0500', -500]], journalType: 'O' }, { date: day, lines: [['1300', -500], ['0500', 500]], journalType: 'O' }, sale])!.warning).toMatch(zero);
  });
});
