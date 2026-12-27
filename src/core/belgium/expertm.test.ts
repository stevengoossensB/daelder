import { describe, expect, it } from 'vitest';
import { DossierBuilder, bookingLine as l, exampleDossier } from '../../../tests/helpers/expertm';
import { type ExpertmPlan, accountTypeOf, compareTrialBalance, expertmYears, parseExpertm, parseTrialBalance, planExpertm, suggestExpertmAccounts, suggestedYears } from './expertm';

const example = (o?: Parameters<typeof exampleDossier>[0]) => parseExpertm(exampleDossier(o).text());
const account = (p: ExpertmPlan, code: string) => p.accounts.find((a) => a.code === code)!;
const perAccount = (p: ExpertmPlan) => Object.fromEntries(p.accounts.map((a) => [a.code, a.closingCents]).filter(([, c]) => c !== 0));

describe('parseExpertm', () => {
  it('reads a dossier', () => {
    const d = example();
    expect(d.years.map((y) => [y.label, y.closed])).toEqual([['2022-2023', true], ['2024', true], ['2025', false]]);
    expect(d.journals.get('K')).toMatchObject({ kind: 'bank', iban: 'BE68539007547034', account: '550000' });
    expect(d.documents.get('S1')).toMatchObject({ number: '2023001', reference: '2023-01', totalCents: 121000, vatCents: 21000 });
    expect(d.skipped).toEqual([{ what: 'assets', count: 2 }]);
    expect(d.vatReturns).toEqual([{ period: '202401', date: '2024-04-20', final: true, dueCents: 10000, refundCents: 0 }]);
  });

  it('reads the same from bytes', () => {
    expect(parseExpertm(new TextEncoder().encode(exampleDossier().text())).entries).toHaveLength(example().entries.length);
  });

  it('refuses something else', () => {
    for (const t of ['', 'hallo', '<xml/>', '{"t":"header","format":"iets"}', '[]']) expect(() => parseExpertm(t)).toThrow('geen omgezette back-up');
    expect(() => parseExpertm(new Uint8Array([0xff, 0xfe, 0x00]))).toThrow('geen omgezette back-up');
    expect(() => parseExpertm('{"t":"header","format":"daelder-expertm","version":2}')).toThrow('nieuwere versie');
    expect(() => parseExpertm(new DossierBuilder({ currency: 'USD' }).text())).toThrow('euro');
  });

  it('refuses a file that is cut off', () => {
    const rows = exampleDossier().text().trimEnd().split('\n');
    expect(() => parseExpertm(rows.slice(0, -1).join('\n'))).toThrow('einde ontbreekt');
    expect(() => parseExpertm(rows.filter((r) => !r.includes('"e":"S4"')).join('\n'))).toThrow('ontbreken boekingen');
    expect(() => parseExpertm(rows.join('\n').slice(0, -20))).toThrow('beschadigd');
  });

  it('refuses entries that do not balance, floats and unknown references', () => {
    const small = () => new DossierBuilder().year(1, '2024-01-01', '2024-12-31', true).add({ t: 'account', code: '550000', name: 'Bank' }, { t: 'account', code: '700000', name: 'Omzet' }, { t: 'journal', id: 'D', name: 'Diversen', kind: 'general' });
    const book = (...lines: Parameters<DossierBuilder['entry']>[5]) => () => parseExpertm(small().entry('M1', 1, 1, '2024-01-02', 'D', lines).text());
    expect(book(l('550000', 100), l('700000', -100))).not.toThrow();
    expect(book(l('550000', 100), l('700000', -99))).toThrow('niet in evenwicht');
    expect(book(l('550000', 0.5), l('700000', -0.5))).toThrow('geheel getal');
    expect(book(l('550000', 100), l('999999', -100))).toThrow('onbekende rekening');
    expect(book(l('550000', 100, { d: 'S7' }), l('700000', -100))).toThrow('onbekend stuk');
  });
});

describe('choosing years', () => {
  it('shows result and size per year, without the appropriation', () => {
    expect(expertmYears(example()).map((y) => [y.label, y.documents, y.resultCents])).toEqual([['2022-2023', 6, 120000], ['2024', 4, 150000], ['2025', 1, 0]]);
  });

  it('suggests every closed year from the start, and never a year that runs', () => {
    expect(suggestedYears(example(), '2026-05-01')).toEqual({ first: 1, last: 2 });
    expect(suggestedYears(example(), '2024-05-01')).toEqual({ first: 1, last: 1 });
    expect(suggestedYears(example(), '2023-05-01')).toBeNull();
    const open = exampleDossier();
    for (const r of open.rows) if (r.t === 'year') r.closed = false;
    expect(suggestedYears(parseExpertm(open.text()), '2026-05-01')).toEqual({ first: 1, last: 3 });
  });
});

describe('planExpertm', () => {
  it('takes all years from the start, without booking the openings twice', () => {
    const p = planExpertm(example(), 1, 2);
    expect(p.problems).toEqual([]);
    expect([p.periodStart, p.periodEnd, p.opening]).toEqual(['2022-11-01', '2024-12-31', null]);
    expect(p.entries).toHaveLength(10);
    // Exactly what Expert/M opens 2025 with.
    expect(perAccount(p)).toMatchObject({ '550000': 1124200, '400000': 250900, '411000': 14700, '440000': -48400, '451000': -71400, '100000': -1000000, '140000': -270000 });
    for (const e of p.entries) expect(e.lines.reduce((s, x) => s + x.cents, 0)).toBe(0);
  });

  it('keeps what is still open as documents, and credit notes on the account', () => {
    const p = planExpertm(example(), 1, 2);
    expect(p.openItems.map((i) => [i.number, i.side, i.totalCents, i.vatCents, i.openCents])).toEqual([['2023-01', 'debtors', 121000, 21000, 21000], ['2024001', 'debtors', 242000, 42000, 242000], ['KH-91', 'creditors', 48400, 8400, 48400]]);
    expect(p.notes.join(' ')).toContain('2024002 (EUR 121,00)');
    const onDocument = p.entries.flatMap((e) => e.lines).filter((x) => x.document === 'S1');
    expect(onDocument.map((x) => x.cents)).toEqual([121000, -100000]);
    expect(p.entries.flatMap((e) => e.lines).some((x) => x.document === 'S2')).toBe(false);
    expect(p.relations.map((r) => r.id).sort()).toEqual(['C1', 'C2', 'S1']);
  });

  it('starts later with the opening balance, split per open document', () => {
    const p = planExpertm(example(), 2, 2);
    expect(p.problems).toEqual([]);
    expect(p.opening).toMatchObject({ date: '2024-01-01', kind: 'opening' });
    expect(p.opening!.lines.filter((x) => x.account === '400000')).toEqual([{ account: '400000', cents: 21000, document: 'S1', relation: 'C1', text: '2023-01' }]);
    expect(perAccount(p)).toMatchObject({ '550000': 1124200, '400000': 250900, '140000': -270000 });
    expect(account(p, '550000')).toMatchObject({ openingCents: 1124200, debitCents: 0, creditCents: 0 });
  });

  it('books in the booking period and keeps the date of the document in the text', () => {
    const p = planExpertm(example(), 2, 2);
    const e = p.entries.find((x) => x.description.startsWith('Aankopen'))!;
    expect([e.date, e.description]).toEqual(['2024-02-01', 'Aankopen 2 (stuk van 15-01-2024)']);
    expect(p.openItems.find((i) => i.number === 'KH-91')!.date).toBe('2024-01-15');
    expect(p.notes.join(' ')).toContain('1 stuk heeft een datum buiten');
  });

  it('keeps a foreign amount in the text', () => {
    const p = planExpertm(example(), 1, 1);
    expect(p.entries.flatMap((e) => e.lines).find((x) => x.text)!.text).toBe('(CHF 340,00)');
  });

  it('adds the entry that brings the result to equity when only the opening balance has it', () => {
    const p = planExpertm(example({ result: 'opening' }), 1, 3);
    expect(p.problems).toEqual([]);
    const added = p.entries.filter((e) => e.kind === 'result');
    expect(added.map((e) => [e.date, e.lines.map((x) => [x.account, x.cents])])).toEqual([
      ['2023-12-31', [['693000', 120000], ['140000', -120000]]],
      ['2024-12-31', [['693000', 150000], ['140000', -150000]]],
    ]);
    expect(perAccount(p)['140000']).toBe(-270000);
  });

  it('refuses an opening balance that is not the closing balance', () => {
    const d = exampleDossier();
    for (const r of d.rows) if (r.t === 'line' && r.e === 'M20' && (r.a === '550000' || r.a === '411000')) r.c = (r.c as number) + (r.a === '550000' ? 500 : -500);
    const parsed = parseExpertm(d.text());
    expect(planExpertm(parsed, 1, 2).problems).toEqual([]);
    expect(planExpertm(parsed, 1, 3).problems).toEqual([expect.stringContaining('411000, 550000')]);
  });

  it('refuses a gap between years, a missing opening and years the wrong way round', () => {
    expect(() => planExpertm(example(), 2, 1)).toThrow('Kies een eerste');
    const gap = new DossierBuilder().year(1, '2022-01-01', '2022-12-31', true).year(2, '2024-01-01', '2024-12-31', true);
    expect(planExpertm(parseExpertm(gap.text()), 1, 2).problems[0]).toContain('ontbreken dagen');
    const none = exampleDossier();
    for (const r of none.rows) if (r.t === 'entry' && r.id === 'M10') r.j = 'D';
    for (const r of none.rows) if (r.t === 'year') r.opening = null;
    expect(planExpertm(parseExpertm(none.text()), 2, 2).problems[0]).toContain('geen beginbalans');
  });

  it('says when the list of open documents in Expert/M differs from the entries', () => {
    const d = exampleDossier();
    for (const r of d.rows) if (r.t === 'doc' && r.id === 'S2') r.open = 500;
    expect(planExpertm(parseExpertm(d.text()), 1, 2).notes.join(' ')).toContain('Bij 1 stuk zegt');
  });
});

describe('accounts', () => {
  it('knows the kind of an account by its number', () => {
    expect(['100000', '173000', '240000', '400000', '440000', '490000', '492000', '550000', '610000', '700000'].map(accountTypeOf)).toEqual(['equity', 'liability', 'asset', 'asset', 'liability', 'asset', 'liability', 'asset', 'expense', 'revenue']);
  });

  it('uses the same number, documents on the account of customers and suppliers, and makes the rest', () => {
    const chart = [
      { code: '400000', type: 'asset' as const, systemRole: 'debtors', iban: null },
      { code: '440000', type: 'liability' as const, systemRole: 'creditors', iban: null },
      { code: '451000', type: 'liability' as const, systemRole: 'vat_payable', iban: null },
      { code: '550000', type: 'asset' as const, systemRole: null, iban: 'BE71096123456769' },
      { code: '612000', type: 'revenue' as const, systemRole: null, iban: null },
    ];
    const s = suggestExpertmAccounts(planExpertm(example(), 1, 2).accounts, chart);
    expect(s.get('400000')).toEqual({ kind: 'existing', code: '400000' });
    expect(s.get('451000')).toEqual({ kind: 'existing', code: '451000' });
    // Another bank account already has 550000 here.
    expect(s.get('550000')).toEqual({ kind: 'new', code: '550001', name: 'KBC zichtrekening', type: 'asset' });
    expect(s.get('612000')).toMatchObject({ kind: 'new', code: '612001', type: 'expense' });
    expect(s.get('700000')).toEqual({ kind: 'new', code: '700000', name: 'Omzet', type: 'revenue' });
  });
});

describe('trial balance', () => {
  const xml = (rows: [string, string, string][]) => `<?xml version="1.0" encoding="utf-8"?><TussentijdseStaat><Rekeningen>${rows.map(([a, d, c]) => `<Rekening><RekeningNummer>${a}</RekeningNummer><BedragDebet>${d}</BedragDebet><BedragCredit>${c}</BedragCredit></Rekening>`).join('')}</Rekeningen></TussentijdseStaat>`;

  it('is compared with a year of the import', () => {
    const d = example();
    const p = planExpertm(d, 1, 2);
    const own = p.balances.find((b) => b.year === 2)!.accounts;
    const say = (c: number) => `${Math.floor(Math.abs(c) / 100)},${String(Math.abs(c) % 100).padStart(2, '0')}`;
    const rows = [...own].map(([a, c]): [string, string, string] => (c > 0 ? [a, say(c), '0,00'] : [a, '0', say(c)]));
    expect(compareTrialBalance(d, p, 2, parseTrialBalance(xml(rows)))).toEqual([]);
    rows.find(([a]) => a === '550000')![1] = '11.242,01';
    expect(compareTrialBalance(d, p, 2, parseTrialBalance(xml(rows)))).toEqual([{ code: '550000', name: 'KBC zichtrekening', importCents: 1124200, trialBalanceCents: 1124201 }]);
    expect(() => compareTrialBalance(d, p, 3, new Map())).toThrow('niet gekozen');
  });

  it('refuses something else', () => {
    expect(() => parseTrialBalance('hallo')).toThrow('geen proefbalans');
    expect(() => parseTrialBalance('<a/>')).toThrow('geen proefbalans');
    expect(() => parseTrialBalance(xml([['550000', '1,234', '0']]))).toThrow('ongeldig bedrag');
  });
});
