import { describe, expect, it } from 'vitest';
import xaf40 from '../../tests/fixtures/xaf/auditfile-4.0.xaf?raw';
import { parseBankFile } from './bank-file';
import { type MatchTransaction, type OpenItem, matcher, suggestMatches } from './bank-matching';
import { BankFileError, pairWithStored } from './bank-statement';
import { type BookingRuleDef, ruleFinder } from './booking-rules';
import { parseIngCsv } from './ing-csv';
import { type ImportMapping, XafError, buildTransactionEntries, deriveOpenItems, parseXaf, parseXafAmount, usedVatCodes, validateMapping } from './xaf';
import { type VatCodeDef } from './vat';

// Security review of phase 8: a small file must not keep the server busy or fill the database. The times are
// far above what the parsers need and far below what they took before (20 seconds up to minutes).
const LIMIT_MS = 3_000;

function timed<T>(fn: () => T): T {
  const start = performance.now();
  const out = fn();
  expect(performance.now() - start).toBeLessThan(LIMIT_MS);
  return out;
}

const HEADER = ['Datum', 'Naam / Omschrijving', 'Rekening', 'Tegenrekening', 'Code', 'Af Bij', 'Bedrag (EUR)', 'Mutatiesoort', 'Mededelingen', 'Saldo na mutatie', 'Tag'];
const csv = (rows: string[][], header = HEADER) => [header, ...rows].map((r) => r.map((f) => `"${f}"`).join(';')).join('\r\n');
const row = (notes: string) => ['20251229', 'Winkel', 'NL61TEST0001234567', '', 'BA', 'Af', '1,00', 'Betaalautomaat', notes, '10,00', ''];

describe('ING CSV', () => {
  it('reads long notifications quickly', () => {
    for (const notes of ['Value date: '.repeat(40_000), 'Valutadatum:'.repeat(40_000), 'Value date:' + ' a'.repeat(250_000), 'x '.repeat(250_000)]) timed(() => parseIngCsv(csv([row(notes)])));
  });

  it('leaves out a value date at the very end only', () => {
    const description = (notes: string) => parseIngCsv(csv([row(notes)])).transactions[0]!.description;
    expect(description('Pas 001 Valutadatum: 29-12-2025')).toBe('Pas 001');
    expect(description('Pas 001 Value date: 29/12/2025 ')).toBe('Pas 001');
    expect(description('Pas 001 Valutadatum: 29-12-2025 en meer')).toBe('Pas 001 Valutadatum: 29-12-2025 en meer');
    expect(description('Pas 001 Valutadatum:')).toBe('Pas 001 Valutadatum:');
    expect(description('Pas 001')).toBe('Pas 001');
  });

  it('refuses a header that would be stored with every transaction', () => {
    expect(() => parseIngCsv(csv([[...row('x'), 'y']], [...HEADER, 'k'.repeat(5_000)]))).toThrow(BankFileError);
    const extra = Array.from({ length: 30 }, (_, i) => `Kolom ${i}`);
    expect(() => parseIngCsv(csv([[...row('x'), ...extra]], [...HEADER, ...extra]))).toThrow(BankFileError);
    const columns = (n: number) => parseIngCsv(csv([[...row('x'), ...Array<string>(n - HEADER.length).fill('y')]], [...HEADER, ...extra.slice(0, n - HEADER.length)]));
    expect(columns(20).transactions).toHaveLength(1);
    expect(() => columns(21)).toThrow(BankFileError);
    expect(() => parseIngCsv(csv([[...row('x'), 'y']], [...HEADER, 'k'.repeat(40)]))).not.toThrow();
    expect(() => parseIngCsv(csv([[...row('x'), 'y']], [...HEADER, 'k'.repeat(41)]))).toThrow(BankFileError);
    expect(parseIngCsv(csv([[...row('x'), 'y']], [...HEADER, 'Nieuwe kolom'])).transactions[0]!.raw).toMatchObject({ 'Nieuwe kolom': 'y' });
  });
});

describe('auditfile', () => {
  const relations = (ids: string[]) => ids.map((id) => `<customerSupplier><custSupID>${id}</custSupID><custSupName>R</custSupName></customerSupplier>`).join('');
  const withRelations = (ids: string[]) => xaf40.replace('</customersSuppliers>', `${relations(ids)}</customersSuppliers>`);

  it('reads many relations quickly, and refuses a double one and far too many', () => {
    const ids = Array.from({ length: 40_000 }, (_, i) => `extra-${i}`);
    const plain = parseXaf(xaf40).customersSuppliers.length;
    expect(timed(() => parseXaf(withRelations(ids))).customersSuppliers).toHaveLength(plain + ids.length);
    expect(() => parseXaf(withRelations(['dubbel', 'dubbel']))).toThrow(/komt twee keer voor/);
    expect(() => timed(() => parseXaf(withRelations(Array.from({ length: 50_001 }, (_, i) => `extra-${i}`))))).toThrow(XafError);
  });

  it('refuses an amount of millions of digits quickly', () => {
    expect(() => timed(() => parseXafAmount('9'.repeat(5_000_000), 'regel'))).toThrow(/te groot/);
    expect(parseXafAmount('000000000012.50', 'regel')).toBe(1250);
  });

  it('accepts exactly the limits of B104 and refuses one more', () => {
    const count = (tag: string) => xaf40.split(`<${tag}>`).length - 1;
    const fill = (closing: string, n: number, item: (i: number) => string) => xaf40.replace(closing, `${Array.from({ length: n }, (_, i) => item(i)).join('')}${closing}`);
    const cases: [string, string, number, (i: number) => string][] = [
      ['ledgerAccount', '</generalLedger>', 5_000, (i) => `<ledgerAccount><accID>extra-${i}</accID><accDesc>x</accDesc><accTp>B</accTp></ledgerAccount>`],
      ['vatCode', '</vatCodes>', 500, (i) => `<vatCode><vatID>extra-${i}</vatID><vatDesc>x</vatDesc></vatCode>`],
      ['customerSupplier', '</customersSuppliers>', 50_000, (i) => `<customerSupplier><custSupID>extra-${i}</custSupID></customerSupplier>`],
      ['journal', '</transactions>', 500, (i) => `<journal><jrnID>extra-${i}</jrnID></journal>`],
    ];
    for (const [tag, closing, max, item] of cases) {
      const room = max - count(tag);
      expect(room, tag).toBeGreaterThan(0);
      expect(() => parseXaf(fill(closing, room, item)), tag).not.toThrow();
      expect(() => parseXaf(fill(closing, room + 1, item)), tag).toThrow(new RegExp(`meer dan ${max} `));
      expect(() => parseXaf(fill(closing, 2, () => item(0))), tag).toThrow(/komt twee keer voor/);
    }
    expect(parseXafAmount('1'.padStart(100, '0'), 'regel')).toBe(100);
    expect(() => parseXafAmount('1'.padStart(101, '0'), 'regel')).toThrow(/te groot/);
  });

  it('allocates many payments of one relation quickly', () => {
    const file = parseXaf(xaf40);
    const n = 20_000;
    const line = (amountCents: number) => ({ nr: null, accountId: 'D', docRef: null, effDate: null, description: null, amountCents, custSupId: 'R', vat: [] });
    const day = (i: number) => new Date(Date.UTC(2025, 0, 1 + (i % 365))).toISOString().slice(0, 10);
    const transactions = Array.from({ length: 2 * n }, (_, i) => ({ index: i, journalId: 'J', nr: String(i), description: null, period: null, date: day(i), lines: [line(i < n ? 100 + i : -(100 + i - n) - 1)] }));
    const mapping: ImportMapping = { accounts: new Map([['D', '1300']]), targetRoles: new Map([['1300', 'debtors']]), targetTypes: new Map([['1300', 'asset']]), vatCodes: new Map() };
    const open = timed(() => deriveOpenItems({ ...file, opening: null, transactions }, mapping));
    const total = open.items.reduce((a, i) => a + i.openCents, 0) + open.unallocated.reduce((a, u) => a + u.amountCents, 0);
    expect(total).toBe(-n);
  });

  // One transaction built from parts; accounts: 100 debtors, 200 revenue, 300 VAT payable.
  const file = (o: { lines: string; vatCodes?: string; accounts?: string }) => `<?xml version="1.0" encoding="UTF-8"?>
<auditfile xmlns="http://www.auditfiles.nl/XAF/3.2"><header><fiscalYear>2024</fiscalYear><startDate>2024-01-01</startDate><endDate>2024-12-31</endDate><curCode>EUR</curCode></header>
<company><companyName>Test</companyName><generalLedger><ledgerAccount><accID>100</accID><accDesc>Debiteuren</accDesc><accTp>B</accTp></ledgerAccount><ledgerAccount><accID>200</accID><accDesc>Omzet</accDesc><accTp>P</accTp></ledgerAccount><ledgerAccount><accID>300</accID><accDesc>Btw</accDesc><accTp>B</accTp></ledgerAccount>${o.accounts ?? ''}</generalLedger>
<vatCodes>${o.vatCodes ?? ''}</vatCodes><customersSuppliers></customersSuppliers>
<transactions><journal><jrnID>V</jrnID><desc>Verkoop</desc><jrnTp>S</jrnTp><transaction><nr>1</nr><trDt>2024-05-01</trDt>${o.lines}</transaction></journal></transactions></company></auditfile>`;
  const line = (account: string, amount: string, type: 'D' | 'C', vat = '') => `<trLine><accID>${account}</accID><amnt>${amount}</amnt><amntTp>${type}</amntTp>${vat}</trLine>`;
  const mapping: ImportMapping = {
    accounts: new Map([['100', 'debtors'], ['200', 'revenue'], ['300', 'vat']]),
    targetRoles: new Map([['debtors', 'debtors'], ['vat', 'vat_payable']]),
    targetTypes: new Map([['debtors', 'asset'], ['revenue', 'revenue'], ['vat', 'liability']]),
    vatCodes: new Map(),
  };

  it('derives the open items of one transaction with many debtor lines quickly', () => {
    // More lines than a file may have, so that the calculation itself is measured.
    const n = 30_000;
    const parsed = parseXaf(file({ lines: line('100', '1.00', 'D') + line('200', '1.00', 'C') }));
    const [debtor, revenue] = parsed.transactions[0]!.lines;
    parsed.transactions[0]!.lines = [...Array.from({ length: n }, () => debtor!), { ...revenue!, amountCents: -100 * n }];
    const open = timed(() => deriveOpenItems(parsed, mapping));
    expect(open.items).toHaveLength(n);
    expect(open.items.every((i) => i.vatCents === 0 && i.openCents === 100)).toBe(true);
  });

  // Our own VAT codes, all on one VAT account, each with one base line of EUR 1 and VAT of 21 cents.
  function manyCodes(codes: number, transactions: number, vatLines: number) {
    const ids = Array.from({ length: codes }, (_, i) => `c${i}`);
    const parsed = parseXaf(file({ vatCodes: ids.map((id) => `<vatCode><vatID>${id}</vatID><vatToPayAccID>300</vatToPayAccID></vatCode>`).join(''), lines: line('100', '1.21', 'D') + line('200', '1.00', 'C') + line('300', '0.21', 'C') }));
    const t = parsed.transactions[0]!;
    const [debtor, revenue, vat] = t.lines;
    const lines = [
      ...ids.map((vatId) => ({ ...revenue!, vat: [{ vatId, rateBps: 2100, amountCents: -21 }] })),
      ...Array.from({ length: vatLines }, () => vat!),
      { ...debtor!, amountCents: 100 * codes + 21 * vatLines },
    ];
    parsed.transactions = Array.from({ length: transactions }, (_, index) => ({ ...t, index, lines }));
    const def = (code: string): VatCodeDef => ({ code, name: code, direction: 'sales', rateBps: 2100, mechanism: 'charged', baseRubric: '1a', vatRubric: '1a', deductionRubric: null, periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null });
    return { parsed, mapping: { ...mapping, vatCodes: new Map(ids.map((id) => [id, def(id)])) } };
  }

  it('finds the VAT lines of many codes on one account quickly, and has a limit on them', () => {
    const many = manyCodes(50, 40, 4_900);
    const entries = timed(() => buildTransactionEntries(many.parsed, many.mapping, { items: [], allocations: new Map(), unallocated: [] }));
    // Each code has its own line, the first ones; the other lines on the account have no code.
    expect(entries[0]!.lines.slice(50, 101).map((l) => l.vatCode)).toEqual([...Array.from({ length: 50 }, (_, i) => `c${i}`), null]);
    const tooMany = manyCodes(51, 1, 51);
    expect(validateMapping(tooMany.parsed, tooMany.mapping)).toEqual([expect.objectContaining({ code: 'vat_multiple_codes' })]);
  });

  it('refuses very long ids and a great many VAT rates', () => {
    const long = (n: number) => file({ lines: line('100', '1.00', 'D') + line('200', '1.00', 'C'), accounts: `<ledgerAccount><accID>${'9'.repeat(n)}</accID><accTp>B</accTp></ledgerAccount>` });
    expect(parseXaf(long(100)).accounts).toHaveLength(4);
    expect(() => parseXaf(long(101))).toThrow(/langer dan 100 tekens/);

    const rates = (n: number) =>
      file({
        vatCodes: '<vatCode><vatID>1</vatID><vatDesc>x</vatDesc></vatCode>',
        lines: Array.from({ length: n }, (_, i) => line('100', '1.00', 'D', `<vat><vatID>1</vatID><vatPerc>${i}</vatPerc></vat>`) + line('200', '1.00', 'C')).join(''),
      });
    expect(usedVatCodes(parseXaf(rates(500))).get('1')!.rates).toHaveLength(500);
    expect(() => parseXaf(rates(501))).toThrow(/meer dan 500 /);
  });
});

describe('long text', () => {
  const xaf = (name: string, nr: string, lines = '') =>
    xaf40.replace(/<custSupName>[^<]*</, `<custSupName>${name}<`).replace(/<transaction>\s*<nr>[^<]*</, `<transaction><nr>${nr}<`).replace('</transaction>', `${lines}</transaction>`);
  const zero = '<trLine><nr>9</nr><accID>2205.01</accID><amnt>0.00</amnt><amntTp>D</amntTp></trLine>';

  it('of an auditfile is cut, and the number of a transaction and its lines have a limit', () => {
    expect(parseXaf(xaf('n'.repeat(1_000_000), '1')).customersSuppliers[0]!.name).toBe('n'.repeat(500));
    expect(() => parseXaf(xaf('n', '9'.repeat(101)))).toThrow(/langer dan 100 tekens/);
    expect(() => parseXaf(xaf('n', '1', zero.repeat(5_001)))).toThrow(/meer dan 5000 regels/);
  });

  it('of a bank file is cut, and the whole text stays with the source fields', () => {
    const notes = `Kenmerk: ${'q '.repeat(100_000)}`;
    const t = timed(() => parseBankFile(new TextEncoder().encode(csv([row(notes)])))).transactions[0]!;
    expect(t.endToEndId).toHaveLength(500);
    expect(t.description).toHaveLength(2000);
    expect(t.raw.Mededelingen).toBe(notes);
  });
});

describe('matching bank transactions', () => {
  const tx = (o: Partial<MatchTransaction>): MatchTransaction => ({ amountCents: 12_100, bookingDate: '2025-12-29', counterpartyName: 'Jansen Bouw', counterpartyIban: null, description: null, paymentReference: null, endToEndId: null, ...o });
  const items = Array.from({ length: 2_000 }, (_, i): OpenItem => ({ kind: 'sales_invoice', id: String(i).padStart(6, '0'), number: `2025-${String(i).padStart(4, '0')}`, contactId: `c${i % 50}`, contactName: `Klant ${i % 50} B.V.`, openCents: 12_100, date: '2025-12-01', dueDate: '2025-12-31' }));

  it('looks through very long text of an earlier import quickly', () => {
    const found = timed(() => suggestMatches(tx({ description: 'Factuur 2025-0042', endToEndId: 'q '.repeat(1_000_000) }), items, new Map()));
    expect(found[0]!.items[0]!.number).toBe('2025-0042');
    expect(found).toHaveLength(5);
  });

  it('goes through many transactions and rules quickly', () => {
    const match = matcher(items, new Map());
    timed(() => { for (let i = 0; i < 500; i++) match(tx({ description: `Betaling ${i}` }), 1); });
    const rules = Array.from({ length: 1_000 }, (_, i): BookingRuleDef => ({ id: String(i), name: `Regel ${i}`, priority: i, matchField: 'description', matchOperator: 'contains', matchValue: `winkel ${i}.`, direction: 'any', action: 'private', ledgerAccountId: null, vatCodeId: null, isActive: true }));
    const rule = ruleFinder(rules);
    timed(() => { for (let i = 0; i < 1_000; i++) rule(tx({ description: 'x '.repeat(1_000) })); });
    expect(rule(tx({ description: 'WINKEL  999.' }))?.id).toBe('999');
  });
});

describe('pairing with stored bank transactions', () => {
  // The rule as it was written first, slow but plain: three passes, each taking the first stored one that fits.
  function plain(stored: readonly (string | null)[], wanted: readonly (string | null)[]) {
    const left = stored.map((account, at) => ({ account, at }));
    const out = wanted.map(() => -1);
    const fits = [(a: string | null, b: string | null) => a === b, (a: string | null, b: string | null) => !a || !b, () => true];
    for (const fit of fits) {
      wanted.forEach((w, i) => {
        const at = out[i]! >= 0 ? -1 : left.findIndex((s) => fit(s.account, w));
        if (at >= 0) out[i] = left.splice(at, 1)[0]!.at;
      });
    }
    return out;
  }

  it('takes the same counter account first, then a missing one, then any other', () => {
    expect(pairWithStored(['a', null, 'b'], ['c', 'b', 'd', 'e'])).toEqual([1, 2, 0, -1]);
    const accounts = [null, '', 'a', 'b', 'c'];
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 5_000; round++) {
      const list = () => Array.from({ length: random(9) }, () => accounts[random(accounts.length)]!);
      const [stored, wanted] = [list(), list()];
      expect(pairWithStored(stored, wanted), JSON.stringify([stored, wanted])).toEqual(plain(stored, wanted));
    }
  });

  it('pairs many equal transactions quickly', () => {
    const n = 100_000;
    const paired = timed(() => pairWithStored(Array<string>(n).fill('a'), Array<string>(n).fill('b')));
    expect(new Set(paired).size).toBe(n);
  });
});
