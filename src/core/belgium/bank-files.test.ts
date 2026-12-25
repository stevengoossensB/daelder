import { describe, expect, it } from 'vitest';
import { CARD_LINES, KBC_IBAN, OGM, OTHER_IBAN, argentaParts, belfiusCsv, codaFile, codaRecord, codaStatement, kbcCsv, zipStored } from '../../../tests/helpers/belgian-bank';
import { parseBankStatements } from '../bank-file';
import { BankFileError, statementWarnings } from '../bank-statement';
import { excelAmountToCents } from './argenta-xlsx';
import { belgianAmountToCents, paymentReferenceIn } from './bank-shared';

// The files of Belgian banks (docs/beslissingen-belgie.md BE19-BE22), with invented data.

const lines = (l: string[]) => new TextEncoder().encode(l.join('\r\n'));
const day1 = { number: 1, date: '2026-01-05', previousDate: '2026-01-02', openingCents: 100_000, transactions: [
  { date: '2026-01-05', amountCents: 12_100, name: 'KLANT ALFA', iban: OTHER_IBAN, ogm: OGM },
  { date: '2026-01-05', amountCents: -4_010, name: 'LEVERANCIER', text: 'FACTUUR 2026-17 '.repeat(8).trim() },
] };
const day2 = { number: 2, date: '2026-01-06', previousDate: '2026-01-05', openingCents: 108_090, transactions: [{ date: '2026-01-06', amountCents: -108_091, name: 'HUUR' }] };

describe('CODA', () => {
  it('merges the statements of one account, with every field', () => {
    const [s, ...rest] = parseBankStatements(codaFile(day1, day2));
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ format: 'coda', accountIban: KBC_IBAN, periodStart: '2026-01-05', periodEnd: '2026-01-06', openingBalanceCents: 100_000, closingBalanceCents: -1 });
    expect(s!.transactions.map((t) => t.amountCents)).toEqual([12_100, -4_010, -108_091]);
    expect(s!.transactions[0]).toMatchObject({ bookingDate: '2026-01-05', valueDate: '2026-01-05', counterpartyName: 'KLANT ALFA', counterpartyIban: OTHER_IBAN, paymentReference: OGM, endToEndId: null, transactionCode: '00150000', bankReference: 'REF00100010000' });
    expect(s!.transactions[1]!.description).toBe('FACTUUR 2026-17 '.repeat(8).trim());
    expect(statementWarnings(s!)).toEqual([]);
  });

  it('a missing statement gives a balance warning; the same statement twice counts once', () => {
    const [gap] = parseBankStatements(codaFile(day1, { ...day2, openingCents: 90_000 }));
    expect(statementWarnings(gap!).map((w) => w.code)).toEqual(['balance_mismatch']);
    expect(parseBankStatements(codaFile(day1, day1))[0]!.transactions).toHaveLength(2);
  });

  it('several accounts give a statement each', () => {
    expect(parseBankStatements(codaFile(day1, { ...day2, iban: OTHER_IBAN })).map((s) => [s.accountIban, s.transactions.length])).toEqual([[KBC_IBAN, 2], [OTHER_IBAN, 1]]);
  });

  it('a statement without movements, an old account number and a zero value date', () => {
    const empty = codaStatement({ ...day1, transactions: [] });
    empty[1] = codaRecord([1, '10001'], [6, '539007547034 EUR'], [43, '0'], [44, '000000001000000'], [59, '020126']);
    expect(parseBankStatements(lines(empty))[0]).toMatchObject({ accountIban: KBC_IBAN, periodStart: '2026-01-05', periodEnd: '2026-01-05', transactions: [] });
    const l = codaStatement(day1);
    l[2] = l[2]!.slice(0, 47) + '000000' + l[2]!.slice(53);
    expect(parseBankStatements(lines(l))[0]!.transactions[0]!.valueDate).toBe('2026-01-05');
  });

  it('details of a globalised movement do not count again; extra information goes in the description', () => {
    const l = codaStatement({ ...day1, transactions: [day1.transactions[1]!] });
    const detail = l[2]!.replace('2100010000', '2100010001').slice(0, 32) + '000000000010000' + l[2]!.slice(47);
    const info = codaRecord([1, '3100010000'], [40, '0'], [41, 'EXTRA UITLEG VAN DE BANK']);
    l.splice(5, 0, detail, info.replace('3100010000', '3100010001'));
    l.splice(5, 0, info);
    const [s] = parseBankStatements(lines(l));
    expect(s!.transactions.map((t) => t.amountCents)).toEqual([-4_010]);
    expect(s!.transactions[0]!.description).toContain('EXTRA UITLEG VAN DE BANK');
    expect(s!.transactions[0]!.raw.details).toContain('2100010001');
  });

  it('a European direct debit gives the mandate and the communication', () => {
    const l = codaStatement({ ...day1, transactions: [{ date: '2026-01-05', amountCents: -4_010 }] });
    const content = `127050126110${'BE12ZZZ0123456789'.padEnd(35)}${'MANDAAT-7'.padEnd(35)}${'ABONNEMENT JANUARI'.padEnd(62)}`.padEnd(149);
    l[2] = l[2]!.slice(0, 61) + '1' + content.slice(0, 53) + l[2]!.slice(115);
    l[3] = l[3]!.slice(0, 10) + content.slice(53, 106) + l[3]!.slice(63);
    l[4] = l[4]!.slice(0, 82) + content.slice(106) + l[4]!.slice(125);
    expect(parseBankStatements(lines(l))[0]!.transactions[0]).toMatchObject({ mandateId: 'MANDAAT-7', description: 'ABONNEMENT JANUARI' });
  });

  it('refuses a cut off file, a lost movement, a third decimal and another currency', () => {
    const l = codaStatement(day1);
    const bad: string[][] = [
      l.slice(0, -1),
      l.slice(0, 5),
      [...l.slice(0, 2), ...l.slice(5)],
      l.map((x) => x.replace('000000000121000', '000000000121001')),
      l.map((x) => (/^[18]/.test(x) ? x.replace('EUR', 'USD') : x)),
      [...l.slice(0, 3), l[3]!.replace('2200010000', '2200090000'), ...l.slice(4)],
    ];
    for (const b of bad) expect(() => parseBankStatements(lines(b))).toThrow(BankFileError);
  });
});

describe('KBC / CBC csv', () => {
  const txs = [
    { date: '2026-01-05', amountCents: 12_100, name: 'KLANT ALFA', iban: OTHER_IBAN, ogm: OGM, statement: '02026001' },
    { date: '2026-01-05', amountCents: -4_010, name: 'LEVERANCIER', text: 'factuur "17"', statement: '02026001' },
    { date: '2026-01-05', amountCents: -500, statement: '', description: 'BETALING VIA BANCONTACT  05-01 05-01-2026 OM 12.30 UUR BAKKER VOORBEELD MET KBC-DEBETKAART 0000' },
  ];

  it('oldest first with balances; transactions without a statement number come last', () => {
    const [s] = parseBankStatements(kbcCsv([{ openingCents: 100_000, transactions: txs }]));
    expect(s).toMatchObject({ format: 'kbc_csv', accountIban: KBC_IBAN, openingBalanceCents: 100_000, closingBalanceCents: 107_590 });
    expect(s!.transactions.map((t) => t.amountCents)).toEqual([12_100, -4_010, -500]);
    expect(s!.transactions[0]!.paymentReference).toBe(OGM);
    expect(s!.transactions[1]!.description).toContain('factuur "17"');
    expect(s!.transactions[2]!.counterpartyName).toBe('BAKKER VOORBEELD');
    expect(statementWarnings(s!)).toEqual([]);
  });

  it('rows in another order within a statement follow the balances; a missing row gives a warning', () => {
    const text = new TextDecoder().decode(kbcCsv([{ openingCents: 0, transactions: [1, 2, 3].map((n) => ({ date: '2026-01-05', amountCents: n * 100, statement: '1' })) }]));
    const [h, a, b, c] = text.trimEnd().split('\r\n');
    const mixed = parseBankStatements(new TextEncoder().encode([h, b, a, c].join('\r')))[0]!;
    expect(mixed.transactions.map((t) => t.amountCents)).toEqual([100, 200, 300]);
    expect(statementWarnings(parseBankStatements(lines([h!, a!, c!]))[0]!).map((w) => w.code)).toEqual(['running_balance_gap']);
  });

  it('several accounts, and refuses another currency', () => {
    const file = kbcCsv([{ openingCents: 0, transactions: [{ date: '2026-01-05', amountCents: 1 }] }, { iban: OTHER_IBAN, openingCents: 0, transactions: [{ date: '2026-01-05', amountCents: 2 }] }]);
    expect(parseBankStatements(file).map((s) => s.accountIban)).toEqual([KBC_IBAN, OTHER_IBAN]);
    expect(() => parseBankStatements(new TextEncoder().encode(new TextDecoder().decode(file).replace(';EUR;', ';USD;')))).toThrow(/EUR/);
  });
});

describe('Belfius csv', () => {
  const transactions = [{ date: '2026-06-01', amountCents: 50_000, name: 'KLANT', ogm: OGM }, { date: '2026-06-30', amountCents: -10_000, name: 'LEVERANCIER' }];

  it('works back from the latest balance', () => {
    const [s] = parseBankStatements(belfiusCsv({ transactions, criteria: ['Boekingsdatum vanaf;01/06/2026', 'Boekingsdatum tot en met;'] }));
    expect(s).toMatchObject({ format: 'belfius_csv', accountIban: OTHER_IBAN, openingBalanceCents: 60_000, closingBalanceCents: 100_000 });
    expect(s!.transactions.map((t) => [t.amountCents, t.paymentReference])).toEqual([[50_000, OGM], [-10_000, null]]);
    expect(s!.notices).toBeUndefined();
  });

  it('no balances when the export stops earlier or is filtered', () => {
    for (const c of ['Boekingsdatum tot en met;29/06/2026', 'Bedrag vanaf;10,00']) {
      const [s] = parseBankStatements(belfiusCsv({ transactions, criteria: [c] }));
      expect(s).toMatchObject({ openingBalanceCents: null, closingBalanceCents: null, notices: [{ code: 'no_balance' }] });
    }
  });
});

describe('Argenta Excel', () => {
  const zip = zipStored({});
  const parse = (parts: Record<string, string>) => parseBankStatements(new Uint8Array([0x50, 0x4b, 3, 4, ...zip]), { workbook: new Map(Object.entries(parts)) });

  it('reads the table without inventing a balance', () => {
    const [s] = parse(argentaParts([{ date: '2026-01-05', amountCents: -22_172, amount: '-221.72000000000003', name: 'VERZEKERAAR & CO', iban: 'BE71 0961 2345 6769', ogm: OGM }, { date: '2026-01-06', amountCents: 50_000 }]));
    expect(s).toMatchObject({ format: 'argenta_xlsx', accountIban: KBC_IBAN, openingBalanceCents: null, closingBalanceCents: null, notices: [{ code: 'no_balance' }] });
    expect(s!.transactions[0]).toMatchObject({ amountCents: -22_172, counterpartyName: 'VERZEKERAAR & CO', counterpartyIban: OTHER_IBAN, paymentReference: OGM });
  });

  it('dates as Excel numbers, and refuses another workbook', () => {
    const parts = argentaParts([{ date: '2026-01-05', amountCents: 100 }]);
    parts['xl/worksheets/sheet1.xml'] = parts['xl/worksheets/sheet1.xml']!.replace(/<c r="B2" t="s"><v>\d+<\/v>/, '<c r="B2"><v>46027</v>');
    expect(parse(parts)[0]!.transactions[0]!.bookingDate).toBe('2026-01-05');
    expect(() => parse({ 'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>' })).toThrow(BankFileError);
    expect(() => parse({ 'xl/worksheets/sheet1.xml': '<worksheet>' })).toThrow(BankFileError);
  });

  it('amounts as Excel writes them', () => {
    expect(['-221.72', '500', '0.28999999999999998', '1E-2', '1.2345600000000001E3', '5.0000000000000003E-2'].map((t) => excelAmountToCents(t, 'bedrag'))).toEqual([-22_172, 50_000, 29, 1, 123_456, 5]);
    expect(() => excelAmountToCents('1.005', 'bedrag')).toThrow(BankFileError);
  });
});

describe('Belfius credit card statement', () => {
  const pdf = new TextEncoder().encode('%PDF-1.4');
  const parse = (l: readonly string[]) => parseBankStatements(pdf, { pdfTexts: ['', l.join('\n')] })[0]!;

  it('the card is an account of its own that the monthly collection brings back to zero', () => {
    const s = parse(CARD_LINES);
    expect(s).toMatchObject({ format: 'belfius_card_pdf', accountIban: 'BELFIUSKAART1234567890', accountName: 'Kredietkaart Belfius 1234', openingBalanceCents: null, notices: [{ code: 'card_account' }] });
    expect(s.transactions.map((t) => [t.bookingDate, t.amountCents, t.counterpartyName])).toEqual([['2025-12-28', -1_743, 'WINKEL EEN BRUSSEL BE'], ['2026-01-10', -101_177, 'WINKEL TWEE DUBLIN IE'], ['2026-02-05', 102_920, 'Belfius']]);
  });

  it('refuses a statement that does not add up and any other PDF', () => {
    expect(() => parse(CARD_LINES.filter((l) => !l.startsWith('10/01')))).toThrow(/tellen niet op/);
    expect(() => parse(['Een factuur'])).toThrow(/alleen de uitgavenstaat/);
  });

  it('a refund inside or outside the total', () => {
    const refund = '12/01 12/01 WINKEL TWEE DUBLIN IE 11,77 EUR +';
    const inside = [...CARD_LINES.slice(0, -1), refund, 'Totaal 1.017,43 EUR -'];
    expect(parse(inside).transactions.at(-1)!.amountCents).toBe(101_743);
    const outside = parse([...CARD_LINES, refund]);
    expect(outside.transactions).toHaveLength(3);
    expect(outside.notices).toMatchObject([{ code: 'card_no_settlement' }]);
  });
});

describe('shared', () => {
  it('amounts and references', () => {
    expect(['1.234,56', '-40,10', '+5,00', '40.10', '1 234,5'].map((t) => belgianAmountToCents(t, 'bedrag'))).toEqual([123_456, -4_010, 500, 4_010, 123_450]);
    for (const t of ['1.234', '', '12,345', 'x']) expect(() => belgianAmountToCents(t, 'bedrag')).toThrow(BankFileError);
    expect(paymentReferenceIn('betaling RF18539007547034')).toBe('RF18539007547034');
    expect(paymentReferenceIn('RF19539007547034', '123456789012')).toBeNull();
  });
});
