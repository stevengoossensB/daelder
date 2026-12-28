import { describe, expect, it } from 'vitest';
import { DossierBuilder, bookingLine as l, exampleDossier } from '../../../tests/helpers/expertm';
import { type ExpertmPlan, accountTypeOf, compareTrialBalance, expertmYears, parseExpertm, parseTrialBalance, planExpertm, suggestExpertmAccounts, suggestedYears, vatHistory } from './expertm';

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

  it('lists the invoices that are not open, only from the chosen years', () => {
    const listed = (first: number, last: number) => planExpertm(example(), first, last).listedItems.map((i) => [i.number, i.side, i.subtotalCents, i.vatCents, i.totalCents, i.restCents]);
    expect(listed(1, 2)).toEqual([['KH-77', 'creditors', 30000, 6300, 36300, 0], ['2023002', 'debtors', 50000, 10500, 60500, 0], ['2024002', 'debtors', -10000, -2100, -12100, -12100]]);
    // S1 and the rest of the first year were booked before 2024.
    expect(listed(2, 2)).toEqual([['2024002', 'debtors', -10000, -2100, -12100, -12100]]);
  });

  it('lists no payment on account or general entry as an invoice', () => {
    const d = exampleDossier();
    d.add({ t: 'doc', id: 'S8', rel: 'C2', nr: '55', date: '2024-03-01', total: -50000, vat: 0, open: 0 }, { t: 'doc', id: 'P8', rel: 'S1', nr: '56', date: '2024-03-01', total: -70000, vat: 0, open: 0 });
    d.entry('B8', 2, 3, '2024-03-01', 'K', [l('550000', -20000), l('400000', -50000, { d: 'S8', r: 'C2' }), l('440000', 70000, { d: 'P8', r: 'S1' })]);
    d.entry('M8', 2, 3, '2024-03-02', 'D', [l('400000', 50000, { d: 'S8', r: 'C2' }), l('440000', -70000, { d: 'P8', r: 'S1' }), l('499000', 20000)]);
    expect(planExpertm(parseExpertm(d.text()), 1, 2).listedItems.map((i) => i.document)).toEqual(['P1', 'S2', 'S4']);
  });

  it('lists an invoice in the year that books it, also when it was paid before', () => {
    const d = exampleDossier();
    d.add({ t: 'doc', id: 'S8', rel: 'C2', nr: '2024009', date: '2024-01-02', total: 50000, vat: 0, open: 0 });
    d.entry('B8', 1, 14, '2023-12-30', 'K', [l('550000', 50000), l('400000', -50000, { d: 'S8', r: 'C2' })]);
    d.entry('S8', 2, 1, '2024-01-02', 'V', [l('400000', 50000, { d: 'S8', r: 'C2' }), l('700000', -50000)]);
    const listed = (first: number, last: number) => planExpertm(parseExpertm(d.text()), first, last).listedItems.map((i) => i.document);
    expect([listed(1, 1), listed(2, 2), listed(1, 2)]).toEqual([['P1', 'S2'], ['S8', 'S4'], ['P1', 'S2', 'S8', 'S4']]);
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

  it('keeps an open invoice of the opening balance when the account of the customers is at zero', () => {
    const d = new DossierBuilder().year(1, '2023-01-01', '2023-12-31', true).year(2, '2024-01-01', '2024-12-31', true, 'M2');
    d.add(...['400000', '550000', '700000', '140000', '693000'].map((code) => ({ t: 'account', code, name: code })));
    d.add({ t: 'journal', id: 'V', name: 'V', kind: 'sales' }, { t: 'journal', id: 'K', name: 'K', kind: 'bank' }, { t: 'journal', id: 'D', name: 'D', kind: 'general' }, { t: 'journal', id: 'O', name: 'O', kind: 'opening' }, { t: 'relation', id: 'C1', name: 'Klant' });
    d.add({ t: 'doc', id: 'S1', rel: 'C1', nr: '1', date: '2023-05-01', total: 100000, vat: 0, open: 60000 }, { t: 'doc', id: 'S2', rel: 'C1', nr: '2', date: '2023-06-01', total: -100000, vat: 0, open: -100000 });
    d.entry('S1', 1, 5, '2023-05-01', 'V', [l('400000', 100000, { d: 'S1' }), l('700000', -100000)]);
    d.entry('B1', 1, 6, '2023-06-01', 'K', [l('550000', 100000), l('400000', -100000, { d: 'S2' })]);
    d.entry('M1', 1, 12, '2023-12-31', 'D', [l('693000', 100000), l('140000', -100000)]);
    d.entry('M2', 2, 0, '2024-01-01', 'O', [l('550000', 100000), l('140000', -100000)]);
    d.entry('B2', 2, 2, '2024-02-01', 'K', [l('550000', 40000), l('400000', -40000, { d: 'S1' })]);
    const p = planExpertm(parseExpertm(d.text()), 2, 2);
    expect(p.problems).toEqual([]);
    expect(p.openItems.map((i) => [i.number, i.openCents])).toEqual([['1', 60000]]);
    expect(p.opening!.lines.filter((x) => x.account === '400000').map((x) => [x.document, x.relation, x.cents])).toEqual([['S1', 'C1', 100000], [null, 'C1', -100000]]);
    expect(perAccount(p)).toEqual({ '400000': -40000, '550000': 140000, '140000': -100000 });
  });

  it('knows an open invoice with which the dossier itself started', () => {
    const dossier = (paid: boolean) => {
      const d = new DossierBuilder().year(1, '2023-01-01', '2023-12-31', true, 'M1').year(2, '2024-01-01', '2024-12-31', true, 'M2');
      d.add(...['400000', '550000', '100000'].map((code) => ({ t: 'account', code, name: code })));
      d.add({ t: 'journal', id: 'K', name: 'K', kind: 'bank' }, { t: 'journal', id: 'O', name: 'O', kind: 'opening' }, { t: 'relation', id: 'C1', name: 'Klant' }, { t: 'doc', id: 'S1', rel: 'C1', nr: '7', date: '2022-12-01', total: 100000, vat: 0, open: paid ? 60000 : 100000 });
      d.entry('M1', 1, 0, '2023-01-01', 'O', [l('400000', 100000, { d: 'S1' }), l('100000', -100000)]);
      if (paid) d.entry('B1', 1, 2, '2023-02-01', 'K', [l('550000', 40000), l('400000', -40000, { d: 'S1' })]);
      // The next opening repeats the document; it does not count twice.
      d.entry('M2', 2, 0, '2024-01-01', 'O', [l('400000', paid ? 60000 : 100000, { d: 'S1' }), ...(paid ? [l('550000', 40000)] : []), l('100000', -100000)]);
      return parseExpertm(d.text());
    };
    for (const [paid, first, open] of [[false, 1, 100000], [true, 1, 60000], [true, 2, 60000]] as const) {
      const p = planExpertm(dossier(paid), first, 2);
      expect([p.problems, p.notes, p.openItems.map((i) => i.openCents)]).toEqual([[], [], [open]]);
      const lines = [...p.opening!.lines, ...p.entries.flatMap((e) => e.lines)].filter((x) => x.document === 'S1');
      expect(lines.reduce((s, x) => s + x.cents, 0)).toBe(open);
    }
  });

  it('names VAT returns by month or by quarter', () => {
    const returns = (...dates: string[]) => vatHistory({ ...example(), vatReturns: dates.map((date, i) => ({ period: `20240${i + 1}`, date, final: true, dueCents: 0, refundCents: 0 })) }, '2024-12-31').map((v) => v.label);
    expect(returns('2024-02-20', '2024-03-20')).toEqual(['02-2024', '01-2024']);
    expect(returns('2024-04-20', '2024-07-20')).toEqual(['Kwartaal 2 2024', 'Kwartaal 1 2024']);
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
