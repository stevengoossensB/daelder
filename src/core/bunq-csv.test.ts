import { describe, expect, it } from 'vitest';
import bunqCsv from '../../tests/fixtures/bank/bunq.csv?raw';
import { parseBankFile, parseBankFiles } from './bank-file';
import { BankFileError, detectBankFormat, statementWarnings } from './bank-statement';
import { parseBunqCsv } from './bunq-csv';

// The fixture is invented. bunq does not describe its CSV and changes it, so every form that is known is here.
const A = 'NL13TEST0123456789';
const HEADER = '"Date","Interest Date","Amount","Account","Counterparty","Name","Description"';
const row = (over: { date?: string; amount?: string; account?: string; name?: string; rest?: string } = {}) =>
  `"${over.date ?? '2026-01-02'}","${over.date ?? '2026-01-02'}","${over.amount ?? '1,00'}","${over.account ?? A}","","${over.name ?? 'Klant'}",${over.rest ?? '"Factuur"'}`;
const file = (...rows: string[]) => [HEADER, ...rows, ''].join('\n');
const texts = (csv: string) => parseBunqCsv(csv).transactions.map((t) => [t.counterpartyName, t.description]);
const bytes = (s: string) => new TextEncoder().encode(s);

describe('the CSV of bunq', () => {
  it('gives every transaction, without a balance', () => {
    const s = parseBunqCsv(bunqCsv);
    expect(s).toMatchObject({ format: 'bunq_csv', accountIban: A, currency: 'EUR', periodStart: '2026-01-02', periodEnd: '2026-02-04', openingBalanceCents: null, closingBalanceCents: null });
    expect(s.transactions.map((t) => [t.bookingDate, t.valueDate, t.amountCents, t.counterpartyIban, t.counterpartyName, t.description])).toEqual([
      ['2026-01-02', '2026-01-02', 242000, 'NL90XBNK0000001001', 'Klant Alfa B.V.', 'Factuur 2026-0001'],
      ['2026-01-05', '2026-01-04', -375, null, 'Koffiehuis "De Hoek"', 'Pinbetaling "De Hoek", Utrecht'],
      ['2026-01-05', '2026-01-04', -375, null, 'Koffiehuis "De Hoek"', 'Pinbetaling "De Hoek", Utrecht'],
      ['2026-01-20', '2026-02-20', -12455, null, 'HOSTING.EXAMPLE', 'HOSTING.EXAMPLE DUBLIN, IE 139.00 USD, 1 USD = 0.89604 EUR'],
      ['2026-02-03', '2026-02-03', -150000, 'NL61TEST0001234567', 'J. Jansen', null],
      ['2026-02-04', '2026-02-04', 37, 'NL28XBNK0000002002', 'bunq', 'Rente'],
    ]);
    expect(s.transactions[0]).toMatchObject({ paymentReference: null, endToEndId: null, mandateId: null, bankReference: null, transactionCode: null, balanceAfterCents: null });
    expect(s.transactions[1]!.raw).toEqual({ Date: '2026-01-05', 'Interest Date': '2026-01-04', Amount: '-3,75', Account: A, Name: 'Koffiehuis "De Hoek"', Description: 'Pinbetaling "De Hoek", Utrecht' });
    expect(statementWarnings(s)).toEqual([]);
  });

  it('is recognised in every form, and is not taken for the CSV of ING', () => {
    const semicolons = bunqCsv.replaceAll('","', '";"');
    const dutch = bunqCsv.replace(HEADER, '"Datum","Rentedatum","Bedrag","Rekening","Tegenrekening","Naam","Omschrijving"');
    const { transactions } = parseBunqCsv(bunqCsv);
    for (const csv of [bunqCsv, semicolons, dutch, bunqCsv.replaceAll('\n', '\r\n'), bunqCsv.trimEnd(), bunqCsv.replaceAll('\n', '\n\n')]) {
      expect(detectBankFormat(csv)).toBe('bunq_csv');
      expect(parseBankFile(bytes(`\uFEFF${csv}`)).transactions).toEqual(transactions);
    }
    expect(parseBankFiles([{ name: 'bunq.csv', bytes: bytes(bunqCsv) }])[0]!.transactions).toHaveLength(6);
  });

  it('reads quotes in every way bunq has written them', () => {
    expect(texts(file(
      row({ name: 'Stichting "Het Goede Doel"', rest: '"Gift"' }),
      row({ name: 'Bakker "Bol', rest: '"Een ""halve"" taart"' }),
      row({ name: 'Bakker ""Bol""', rest: '"""Heel"""' }),
      row({ name: 'Jansen, P.', rest: '"a"",""b"' }),
      // October 2026: the description between two quotes on each side.
      row({ rest: '""Rekening september, deel 2""' }),
      row({ rest: '""' }),
    ))).toEqual([
      ['Stichting "Het Goede Doel"', 'Gift'],
      ['Bakker "Bol', 'Een "halve" taart'],
      ['Bakker "Bol"', '"Heel"'],
      ['Jansen, P.', 'a","b'],
      ['Klant', 'Rekening september, deel 2'],
      ['Klant', null],
    ]);
  });

  it('reads a description of several lines', () => {
    expect(texts(file(row({ rest: '"Regel 1\nRegel 2\n\nRegel 4"' }), row()))).toEqual([['Klant', 'Regel 1 Regel 2 Regel 4'], ['Klant', 'Factuur']]);
  });

  it.each([
    ['1.234,56', 123456],
    ['-1.234.567,89', -123456789],
    ['1234,56', 123456],
    ['1,234.56', 123456],
    ['-1234.56', -123456],
    ['0,00', 0],
    ['-0,00', 0],
  ])('reads the amount %s', (amount, cents) => expect(parseBunqCsv(file(row({ amount }))).transactions[0]!.amountCents).toBe(cents));

  it('puts the oldest transaction first, and keeps the order of a day', () => {
    const order = (...rows: [string, string][]) => parseBunqCsv(file(...rows.map(([date, name]) => row({ date, name })))).transactions.map((t) => t.counterpartyName).join('');
    expect(order(['2026-01-01', 'a'], ['2026-01-02', 'b'], ['2026-01-02', 'c'], ['2026-01-03', 'd'])).toBe('abcd');
    expect(order(['2026-01-03', 'd'], ['2026-01-02', 'c'], ['2026-01-02', 'b'], ['2026-01-01', 'a'])).toBe('abcd');
    expect(order(['2026-01-01', 'a'], ['2026-01-03', 'c'], ['2026-01-02', 'b'], ['2026-01-04', 'd'])).toBe('abcd');
  });

  it.each([
    ['nothing in it', ' ', /leeg/],
    ['only the header', file(), /geen transacties/],
    ['a column less', file(row()).replace(',"Description"', ''), /kolommen/],
    ['an amount with one decimal', file(row({ amount: '12,1' })), /bedrag in regel 2/],
    ['an amount without decimals', file(row({ amount: '1.234' })), /bedrag in regel 2/],
    ['an amount with mixed separators', file(row({ amount: '1,234,56' })), /bedrag in regel 2/],
    ['an amount that is too large', file(row({ amount: '99999999999999,00' })), /te groot/],
    ['a date in another order', file(row(), row({ date: '02-01-2026' })), /datum in regel 3/],
    ['a day that does not exist', file(row({ date: '2026-02-30' })), /datum in regel 2/],
    ['no account', file(row({ account: '' })), /geen rekeningnummer/],
    ['two accounts', file(row(), row({ account: 'NL61TEST0001234567' })), /meer dan één rekening/],
    ['a field less', file(row(), '"2026-01-02","2026-01-02","1,00"'), /Regel 3/],
    // Whatever is wrong with a line, the transaction in it may never disappear in the text of another one.
    ['a line without quotes', file(row(), `2026-01-03,2026-01-03,"5,00","${A}","","X","Y"`), /Regel 3/],
    ['a line that breaks off, with another behind it', file(row().slice(0, -1), row()), /Regel 2/],
    ['a last line that breaks off', file(row(), row().slice(0, -1)), /Regel 3/],
    ['a very long text', file(row({ name: 'x'.repeat(5000) })), /Regel 2/],
  ])('refuses a file with %s', (_, csv, message) => {
    expect(() => parseBunqCsv(csv)).toThrow(BankFileError);
    expect(() => parseBunqCsv(csv)).toThrow(message);
  });

  it('a file made to be slow is not', () => {
    const started = performance.now();
    const text = '","'.repeat(1300);
    try { parseBunqCsv(file(...Array.from({ length: 2500 }, () => row({ rest: `"${text}a"b"` })))); } catch { /* refused is fine too */ }
    try { parseBunqCsv(file(row({ rest: `"${'\n'.repeat(5_000_000)}` }))); } catch { /* same */ }
    try { parseBunqCsv(file(row({ rest: `"${'x\n'.repeat(2_000_000)}` }))); } catch { /* same */ }
    // About two seconds, and minutes if the work grew faster than the file. Wide, for a busy computer.
    expect(performance.now() - started).toBeLessThan(15_000);
  }, 30_000);
});
