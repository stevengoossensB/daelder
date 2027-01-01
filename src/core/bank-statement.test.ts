import { describe, expect, it } from 'vitest';
import camtXml from '../../tests/fixtures/bank/ing-camt053.xml?raw';
import camtExpected from '../../tests/fixtures/bank/ing-camt053.verwacht.json';
import ingCsv from '../../tests/fixtures/bank/ing.csv?raw';
import csvExpected from '../../tests/fixtures/bank/ing-csv.verwacht.json';
import {
  BankFileError,
  type ParsedStatement,
  assignDedupeSequence,
  continuityWarning,
  storedCheckWindow,
  storedPeriodWarning,
  decodeBankFile,
  dedupeKeyMaterial,
  detectBankFormat,
  partDayWarnings,
  sharedDays,
  statementWarnings,
  withoutTransactionsBefore,
} from './bank-statement';
import { parseBankFile } from './bank-file';
import { parseCamt053 } from './camt053';
import { parseIngCsv } from './ing-csv';

const withoutRaw = (s: ParsedStatement) => ({ ...s, transactions: s.transactions.map(({ raw: _raw, ...t }) => t) });
const bytes = (s: string) => new TextEncoder().encode(s);

/** The fixture CSV with the data rows in `keep` (indexes into the newest-first data rows). */
function csvRows(filter: (row: string, i: number) => boolean): string {
  const [header, ...rows] = ingCsv.trimEnd().split('\r\n');
  return [header, ...rows.filter(filter)].join('\r\n') + '\r\n';
}

const CSV_HEADER_NL = '"Datum";"Naam / Omschrijving";"Rekening";"Tegenrekening";"Code";"Af Bij";"Bedrag (EUR)";"Mutatiesoort";"Mededelingen";"Saldo na mutatie";"Tag"';

describe('every file in tests/fixtures/bank gives exactly the expected transactions', () => {
  it('CAMT.053', () => {
    expect(withoutRaw(parseCamt053(camtXml))).toEqual(camtExpected);
  });

  it('ING CSV (English headers)', () => {
    expect(withoutRaw(parseIngCsv(ingCsv))).toEqual(csvExpected);
  });

  it('count and sum agree with the header of the CAMT file (TxsSummry)', () => {
    const s = parseCamt053(camtXml);
    expect(s.transactions).toHaveLength(66);
    const abs = s.transactions.reduce((a, t) => a + Math.abs(t.amountCents), 0);
    expect(abs).toBe(722314);
    const credit = s.transactions.filter((t) => t.amountCents > 0);
    expect(credit).toHaveLength(4);
    expect(credit.reduce((a, t) => a + t.amountCents, 0)).toBe(508896);
  });

  it('opening balance plus all transactions is the closing balance, in both formats', () => {
    for (const s of [parseCamt053(camtXml), parseIngCsv(ingCsv)]) {
      const net = s.transactions.reduce((a, t) => a + t.amountCents, 0);
      expect(s.openingBalanceCents! + net).toBe(s.closingBalanceCents);
      expect(statementWarnings(s)).toEqual([]);
    }
  });

  it('both formats of the same period give the same dedupe keys and sequences', () => {
    const keys = (s: ParsedStatement) => {
      const seq = assignDedupeSequence(s.transactions.map((t) => dedupeKeyMaterial(s.accountIban, t)));
      return s.transactions.map((t, i) => `${dedupeKeyMaterial(s.accountIban, t)}#${seq[i]}`).sort();
    };
    const camt = keys(parseCamt053(camtXml));
    expect(new Set(camt).size).toBe(66);
    expect(keys(parseIngCsv(ingCsv))).toEqual(camt);
  });

  it('parseBankFile detects the format from the bytes', () => {
    expect(detectBankFormat(camtXml)).toBe('camt053');
    expect(detectBankFormat(ingCsv)).toBe('ing_csv');
    expect(parseBankFile(bytes(camtXml)).format).toBe('camt053');
    expect(parseBankFile(bytes(`\uFEFF${ingCsv}`)).format).toBe('ing_csv');
  });

  it('keeps the raw fields of each transaction for the audit trail', () => {
    const camt = parseCamt053(camtXml).transactions[0]!;
    expect(camt.raw).toMatchObject({ ntryRef: 'NTRY00000001', acctSvcrRef: 'SVCR00000001', proprietaryCode: '01018' });
    const csv = parseIngCsv(ingCsv).transactions.at(-1)!;
    expect(csv.raw).toMatchObject({ Code: 'DV', 'Transaction type': 'Various' });
  });
});

describe('ING CSV variants', () => {
  it('Dutch headers, Af/Bij and Dutch labels give the same result as English', () => {
    const nl = ingCsv
      .replace(/^.*\r\n/, `${CSV_HEADER_NL}\r\n`)
      .replace(/"Debit"/g, '"Af"')
      .replace(/"Credit"/g, '"Bij"')
      .replace(/Name: /g, 'Naam: ')
      .replace(/Description: /g, 'Omschrijving: ')
      .replace(/Reference: /g, 'Kenmerk: ')
      .replace(/Mandate ID: /g, 'Machtiging ID: ')
      .replace(/Creditor ID: /g, 'Incassant ID: ')
      .replace(/Value date: (\d\d)\/(\d\d)\/(\d{4})/g, 'Valutadatum: $1-$2-$3');
    const s = withoutRaw(parseIngCsv(nl));
    expect(s.transactions.map((t) => ({ ...t, description: t.description?.replace('Valutadatum', 'Value date') }))).toEqual(
      csvExpected.transactions,
    );
  });

  it('a file in chronological order gives the same transactions', () => {
    const [header, ...rows] = ingCsv.trimEnd().split('\r\n');
    const asc = [header, ...rows.reverse()].join('\r\n');
    expect(withoutRaw(parseIngCsv(asc))).toEqual(csvExpected);
  });

  it('comma separated, without balance column: no balances, no warnings', () => {
    const text = [
      '"Datum","Naam / Omschrijving","Rekening","Tegenrekening","Code","Af Bij","Bedrag (EUR)","Mutatiesoort","Mededelingen"',
      '"20260105","Klant Alfa B.V.","NL61TEST0001234567","NL90XBNK0000001001","OV","Bij","121,00","Overschrijving","Naam: Klant Alfa B.V. Omschrijving: Factuur 2026-0001 IBAN: NL90XBNK0000001001"',
      '"20260103","Winkel","NL61TEST0001234567","","BA","Af","5,5","Betaalautomaat","Pasvolgnr: 001"',
    ].join('\n');
    const s = parseIngCsv(text);
    expect(s.openingBalanceCents).toBeNull();
    expect(s.closingBalanceCents).toBeNull();
    expect(s.transactions.map((t) => [t.bookingDate, t.amountCents, t.description])).toEqual([
      ['2026-01-03', -550, 'Pasvolgnr: 001'],
      ['2026-01-05', 12100, 'Factuur 2026-0001'],
    ]);
    expect(statementWarnings(s)).toEqual([]);
  });

  it('a missing transaction shows as a balance warning, not an error', () => {
    const s = parseIngCsv(csvRows((_, i) => i !== 10));
    expect(s.transactions).toHaveLength(65);
    const w = statementWarnings(s);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ code: 'running_balance_gap' });
  });

  it.each([
    ['an unknown header', ingCsv.replace('"Amount (EUR)"', '"Bedrag"'), /kolom/],
    ['a row with too few fields', csvRows((_, i) => i < 3).replace(/;"Various";[^\r]*/, ''), /Regel 2 /],
    ['an amount with a thousands separator', ingCsv.replace('"17,76"', '"1.017,76"'), /bedrag/i],
    ['an amount as float text', ingCsv.replace('"17,76"', '"10.4"'), null],
    ['an invalid date', ingCsv.replace('"20251229"', '"20251329"'), /datum/i],
    ['an unknown debit/credit value', ingCsv.replace('"Debit"', '"Out"'), /Af\/Bij|Debit\/credit/],
    ['two accounts in one file', ingCsv.replace(/"NL61TEST0001234567";"";"DV"/, '"NL13TEST0123456789";"";"DV"'), /rekening/],
    ['an empty file', '', /leeg/],
    ['only a header', `${ingCsv.split('\r\n')[0]}\r\n`, /geen transacties/],
  ])('rejects %s', (_name, text, message) => {
    if (message === null) {
      // "10.4" is a valid amount with one decimal: 10,40.
      expect(parseIngCsv(text).transactions.at(-1)!.amountCents).toBe(-1040);
      return;
    }
    expect(() => parseIngCsv(text)).toThrow(BankFileError);
    expect(() => parseIngCsv(text)).toThrow(message);
  });
});

describe('CAMT.053 variants and broken files', () => {
  it('a file without TxsSummry and with a missing entry parses, with a balance warning', () => {
    const noSummary = camtXml.replace(/<TxsSummry>[\s\S]*?<\/TxsSummry>/, '').replace(/<Ntry><NtryRef>NTRY00000005<\/NtryRef>[\s\S]*?<\/Ntry>/, '');
    const s = parseCamt053(noSummary);
    expect(s.transactions).toHaveLength(65);
    expect(statementWarnings(s)).toEqual([expect.objectContaining({ code: 'balance_mismatch' })]);
  });

  it('entries that are not booked (PDNG) are skipped', () => {
    const pending = camtXml.replace('<NtryRef>NTRY00000005</NtryRef>', '<NtryRef>NTRY00000005</NtryRef>').replace(/(<NtryRef>NTRY00000005<\/NtryRef>[\s\S]*?<Sts>)BOOK/, '$1PDNG');
    const s = parseCamt053(pending.replace(/<TxsSummry>[\s\S]*?<\/TxsSummry>/, ''));
    expect(s.transactions).toHaveLength(65);
  });

  it('camt.053.001.08: Sts/Cd, Cdtr/Pty/Nm and DtTm are read too', () => {
    const v8 = camtXml
      .replace(/camt\.053\.001\.02/g, 'camt.053.001.08')
      .replace(/<Sts>BOOK<\/Sts>/g, '<Sts><Cd>BOOK</Cd></Sts>')
      .replace(/<Cdtr><Nm>([^<]*)<\/Nm>/g, '<Cdtr><Pty><Nm>$1</Nm></Pty>')
      .replace(/<Dbtr><Nm>([^<]*)<\/Nm>/g, '<Dbtr><Pty><Nm>$1</Nm></Pty>')
      .replace(/<BookgDt><Dt>([^<]*)<\/Dt><\/BookgDt>/g, '<BookgDt><DtTm>$1T10:00:00</DtTm></BookgDt>');
    const s = withoutRaw(parseCamt053(v8));
    expect(s.transactions.map((t) => [t.bookingDate, t.counterpartyName])).toEqual(camtExpected.transactions.map((t) => [t.bookingDate, t.counterpartyName]));
  });

  it('a structured creditor reference becomes the payment reference', () => {
    const s = parseCamt053(camtXml);
    const withRef = s.transactions.filter((t) => t.paymentReference);
    expect(withRef.length).toBe(camtExpected.transactions.filter((t) => t.paymentReference).length);
  });

  it('entities and namespace prefixes are decoded', () => {
    const prefixed = camtXml
      .replace('xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"', 'xmlns:c="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"')
      .replace(/<(\/?)([A-Z][A-Za-z]*)/g, '<$1c:$2')
      .replace('Klant Alfa B.V.', 'Klant Alfa &amp; Zn B.V.');
    const s = parseCamt053(prefixed);
    expect(s.transactions).toHaveLength(66);
    expect(s.transactions.some((t) => t.counterpartyName === 'Klant Alfa & Zn B.V.')).toBe(true);
  });

  it.each([
    ['truncated XML', camtXml.slice(0, 5000), /XML/],
    ['a count that does not match the header', camtXml.replace('<NbOfNtries>66</NbOfNtries>', '<NbOfNtries>67</NbOfNtries>'), /aantal/],
    ['a sum that does not match the header', camtXml.replace('<Sum>7223.14</Sum>', '<Sum>7223.15</Sum>'), /som/],
    ['another currency', camtXml.replace('<Ccy>EUR</Ccy>', '<Ccy>USD</Ccy>'), /EUR/],
    ['an amount with three decimals', camtXml.replace('<Amt Ccy="EUR">22.56</Amt>', '<Amt Ccy="EUR">22.565</Amt>'), /bedrag/i],
    ['a negative amount (the sign is in CdtDbtInd)', camtXml.replace('<Amt Ccy="EUR">22.56</Amt>', '<Amt Ccy="EUR">-22.56</Amt>'), /negatief/],
    ['a missing closing balance', camtXml.replace('<Cd>CLBD</Cd>', '<Cd>XXXX</Cd>'), /eindsaldo/],
    ['another message type', camtXml.replace(/BkToCstmrStmt/g, 'BkToCstmrAcctRpt'), /CAMT\.053/],
    ['an invalid booking date', camtXml.replace('<BookgDt><Dt>2025-01-02</Dt>', '<BookgDt><Dt>2025-02-30</Dt>'), /datum/i],
  ])('rejects %s', (_name, text, message) => {
    expect(() => parseCamt053(text)).toThrow(BankFileError);
    expect(() => parseCamt053(text)).toThrow(message);
  });

  it('two statements of the same account in one file are merged; a gap between them is an error', () => {
    const [head, rest] = [camtXml.slice(0, camtXml.indexOf('<Stmt>')), camtXml.slice(camtXml.indexOf('<Stmt>'))];
    const stmt = rest.slice(0, rest.indexOf('</Stmt>') + '</Stmt>'.length);
    const tail = rest.slice(rest.indexOf('</Stmt>') + '</Stmt>'.length);
    // Second statement: same period shifted to 2026, opening = closing of the first.
    const second = stmt
      .replace(/2025-/g, '2026-')
      .replace(/2024-12-31/g, '2025-12-31')
      .replace(/<Amt Ccy="EUR">1586\.51<\/Amt>/g, '<Amt Ccy="EUR">4541.29</Amt>')
      .replace(/<Cd>CLBD<\/Cd><\/CdOrPrtry><\/Tp><Amt Ccy="EUR">4541\.29/, '<Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">7496.07')
      .replace(/NTRY0/g, 'NTRY1');
    const merged = parseCamt053(head + stmt + second + tail);
    expect(merged.transactions).toHaveLength(132);
    expect(merged.periodStart).toBe('2025-01-01');
    expect(merged.periodEnd).toBe('2026-12-31');
    expect(merged.openingBalanceCents).toBe(158651);
    expect(merged.closingBalanceCents).toBe(749607);
    // The newest statement first gives the same result.
    expect(parseCamt053(head + second + stmt + tail)).toEqual(merged);
    const gap = second.replace('<Amt Ccy="EUR">4541.29</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt>', '<Amt Ccy="EUR">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-01-01</Dt>');
    expect(() => parseCamt053(head + stmt + gap + tail)).toThrow(/sluit niet aan/);
  });
});

describe('decoding and detection', () => {
  it('reads UTF-8 with or without BOM and falls back to Windows-1252', () => {
    expect(decodeBankFile(bytes('\uFEFFabc'))).toBe('abc');
    expect(decodeBankFile(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe('Café');
  });

  it('refuses an unknown file', () => {
    expect(() => parseBankFile(bytes('%PDF-1.4'))).toThrow(BankFileError);
    expect(() => detectBankFormat('hello')).toThrow(/CAMT\.053.*CSV/);
  });
});

describe('import start date and continuity', () => {
  it('skips transactions before the import start date and moves the opening balance', () => {
    const s = parseCamt053(camtXml);
    const r = withoutTransactionsBefore(s, '2025-07-01');
    expect(r.skipped).toBe(s.transactions.filter((t) => t.bookingDate < '2025-07-01').length);
    expect(r.statement.periodStart).toBe('2025-07-01');
    const skippedSum = s.transactions.filter((t) => t.bookingDate < '2025-07-01').reduce((a, t) => a + t.amountCents, 0);
    expect(r.statement.openingBalanceCents).toBe(158651 + skippedSum);
    expect(statementWarnings(r.statement)).toEqual([]);
    expect(withoutTransactionsBefore(s, null)).toEqual({ statement: s, skipped: 0 });
    expect(withoutTransactionsBefore(s, '2024-01-01').skipped).toBe(0);
  });

  it('a file that ends before the import start date only keeps a balance when it reaches that date', () => {
    const s = parseCamt053(camtXml);
    // The file ends on 2025-12-31.
    expect(withoutTransactionsBefore(s, '2026-01-01').statement).toMatchObject({ periodStart: '2026-01-01', openingBalanceCents: 454129, closingBalanceCents: 454129, transactions: [] });
    expect(withoutTransactionsBefore(s, '2026-01-02')).toMatchObject({ skipped: 66, statement: { periodStart: '2026-01-02', openingBalanceCents: null, closingBalanceCents: null, transactions: [] } });
  });

  it.each([
    ['connects', { periodStart: '2025-01-01', openingBalanceCents: 1000 }, 250, { periodStart: '2025-02-01', openingBalanceCents: 1250 }, null],
    ['does not connect', { periodStart: '2025-01-01', openingBalanceCents: 1000 }, 250, { periodStart: '2025-02-01', openingBalanceCents: 1200 }, -50],
    ['earlier file without balances', { periodStart: '2025-01-01', openingBalanceCents: null }, 250, { periodStart: '2025-02-01', openingBalanceCents: 1200 }, undefined],
  ] as const)('continuity: %s', (_n, earlier, sumBetween, later, difference) => {
    const w = continuityWarning({ earlier, storedSumBetweenCents: sumBetween, later });
    if (difference === null || difference === undefined) expect(w).toBeNull();
    else expect(w).toMatchObject({ code: 'continuity_mismatch', differenceCents: difference });
  });
});

describe('stored period check', () => {
  it('a CAMT file is checked over its whole period', () => {
    const w = storedCheckWindow(parseCamt053(camtXml))!;
    expect(w).toEqual({ from: '2025-01-01', to: '2025-12-31', expectedNetCents: 454129 - 158651 });
  });

  it('a CSV file only over the days strictly between its first and last day', () => {
    const s = parseIngCsv(ingCsv);
    const w = storedCheckWindow(s)!;
    const first = s.transactions[0]!.bookingDate;
    const last = s.transactions.at(-1)!.bookingDate;
    expect(w.from > first && w.to < last).toBe(true);
    const inside = s.transactions.filter((t) => t.bookingDate >= w.from && t.bookingDate <= w.to).reduce((a, t) => a + t.amountCents, 0);
    expect(w.expectedNetCents).toBe(inside);
    expect(storedPeriodWarning({ window: w, storedSumCents: inside })).toBeNull();
  });

  it.each([
    ['one transaction too few stored', -50],
    ['one transaction stored twice', 50],
  ] as const)('%s', (_n, difference) => {
    const window = { from: '2025-01-01', to: '2025-12-31', expectedNetCents: 500 };
    expect(storedPeriodWarning({ window, storedSumCents: 500 + difference })).toMatchObject({ code: 'stored_balance_mismatch', differenceCents: difference });
  });

  it('a file without balances, or a CSV of one day, cannot be checked; days without transactions in between count as 0', () => {
    const s = parseCamt053(camtXml);
    expect(storedCheckWindow({ ...s, openingBalanceCents: null })).toBeNull();
    expect(storedCheckWindow(parseIngCsv(csvRows((_, i) => i < 1)))).toBeNull();
    const twoDays = parseIngCsv(csvRows((_, i) => i < 2));
    expect(storedCheckWindow(twoDays)).toMatchObject({ expectedNetCents: 0 });
  });
});

describe('files that each hold a part of a day (B246)', () => {
  const DAY = '2026-11-02';
  // With a transaction on its first and on its last day, unless `days` says otherwise.
  const file = (periodStart: string, periodEnd: string, openingBalanceCents: number | null, closingBalanceCents: number | null, days: string[] = [periodStart, periodEnd]) => ({ periodStart, periodEnd, openingBalanceCents, closingBalanceCents, days });
  const part = (opening: number | null, closing: number | null) => file(DAY, DAY, opening, closing);
  const morning = part(1000, 950);
  const evening = part(950, 900);

  it('one goes on where the other one ends, on the same day and in either order', () => {
    expect(sharedDays(evening, [morning])).toEqual([DAY]);
    expect(sharedDays(morning, [evening])).toEqual([DAY]);
    const october = file('2026-10-20', DAY, 1200, 950);
    expect(sharedDays(evening, [october])).toEqual([DAY]);
    expect(sharedDays(october, [evening])).toEqual([DAY]);
    // At its first and at its last day.
    expect(sharedDays(file(DAY, '2026-11-20', 950, 700), [part(700, 600), morning, file('2026-11-20', '2026-11-30', 700, 650)])).toEqual([DAY, '2026-11-20']);
  });

  it('the same file again shares no day, and the same part next to another one does', () => {
    expect(sharedDays(morning, [morning])).toEqual([]);
    // Without a net amount a file goes on from itself.
    expect(sharedDays(part(950, 950), [part(950, 950)])).toEqual([]);
    expect(sharedDays(evening, [morning, evening])).toEqual([DAY]);
  });

  it('a file without a transaction on that day holds no part of it', () => {
    // Downloaded in the morning, before anything of that day was on it.
    expect(sharedDays(evening, [file('2026-10-20', DAY, 1200, 950, ['2026-10-20'])])).toEqual([]);
    expect(sharedDays(file('2026-10-20', DAY, 1200, 950, ['2026-10-20']), [evening])).toEqual([]);
    // A file from before the start of the books, of which only the balance of the first day is left.
    const before = file(DAY, DAY, 1000, 1000, []);
    expect(sharedDays(file(DAY, '2026-11-30', 1000, 900), [before])).toEqual([]);
    expect(sharedDays(part(1000, 950), [before])).toEqual([]);
    // The other way round: the later file starts on the day but has nothing on it.
    expect(sharedDays(file(DAY, '2026-11-30', 950, 900, ['2026-11-30']), [morning])).toEqual([]);
  });

  it('whole days, other days, or no balance: no day is shared', () => {
    expect(sharedDays(part(1000, 900), [morning, evening])).toEqual([]);
    expect(sharedDays(file('2026-11-03', '2026-11-30', 950, 900), [morning])).toEqual([]);
    expect(sharedDays(file(DAY, '2026-11-30', 1000, 900), [file('2026-10-01', DAY, 1200, 950)])).toEqual([]);
    expect(sharedDays(part(null, null), [morning, part(null, null)])).toEqual([]);
    expect(sharedDays(evening, [])).toEqual([]);
  });

  it('warns about what was skipped on a shared day, as something that may be wrong', () => {
    const skipped = [{ bookingDate: '2026-11-01', amountCents: -9900 }, { bookingDate: DAY, amountCents: -5000 }, { bookingDate: DAY, amountCents: 1250 }];
    expect(partDayWarnings([DAY], skipped)).toEqual([
      {
        code: 'part_day_duplicate',
        message:
          'Dit bestand en een eerder bestand lijken elk een deel van 02-11-2026 te bevatten. Van die dag zijn 2 transacties overgeslagen als dubbel (EUR -50,00 en EUR 12,50), maar het kunnen ook andere betalingen zijn met hetzelfde bedrag en dezelfde tegenrekening. ' +
          'Vergelijk het saldo van die dag met je bank. Ontbreekt er iets, importeer dan een bestand waar die hele dag in staat, of de zip van de bank.',
      },
    ]);
    expect(partDayWarnings([DAY], skipped.slice(0, 2))[0]!.message).toContain('Van die dag is 1 transactie van EUR -50,00 overgeslagen als dubbel, maar het kan ook een andere betaling zijn');
    expect(partDayWarnings([DAY], skipped.slice(0, 1))).toEqual([]);
    expect(partDayWarnings([], skipped)).toEqual([]);
    // Money in and out is not added up, and a long list is cut off.
    const many = [5000, -5000, 100, 200, 300, 400].map((amountCents) => ({ bookingDate: DAY, amountCents }));
    expect(partDayWarnings([DAY], many)[0]!.message).toContain('zijn 6 transacties overgeslagen als dubbel (EUR 50,00, EUR -50,00, EUR 1,00, EUR 2,00 en nog 2), maar');
  });
});

describe('CAMT counterparty fallback', () => {
  it('a receipt whose debtor is our own account (a returned direct debit) takes the creditor as counterparty', () => {
    // Turn the first entry (a direct debit to a supplier) into a return: credited, with our own IBAN as debtor.
    const returned = camtXml.replace(
      /(<NtryRef>NTRY00000001<\/NtryRef><Amt Ccy="EUR">22\.56<\/Amt><CdtDbtInd>)DBIT(<\/CdtDbtInd>[\s\S]*?<\/RltdPties>)/,
      (_m, a: string, b: string) => `${a}CRDT${b.replace('</RltdPties>', '<DbtrAcct><Id><IBAN>NL61TEST0001234567</IBAN></Id></DbtrAcct><Dbtr><Nm>Wij zelf</Nm></Dbtr></RltdPties>')}`,
    ).replace(/<TxsSummry>[\s\S]*?<\/TxsSummry>/, '');
    const t = parseCamt053(returned).transactions[0]!;
    expect(t.amountCents).toBe(2256);
    expect([t.counterpartyName, t.counterpartyIban]).toEqual([camtExpected.transactions[0]!.counterpartyName, camtExpected.transactions[0]!.counterpartyIban]);
  });

  it('a payment without creditor account takes the debtor side when that is someone else', () => {
    const noCreditor = camtXml
      .replace(/(<NtryRef>NTRY00000001<\/NtryRef>[\s\S]*?)<RltdPties>[\s\S]*?<\/RltdPties>/, '$1<RltdPties><Dbtr><Nm>Andere partij</Nm></Dbtr><DbtrAcct><Id><IBAN>NL20XBNK0000009999</IBAN></Id></DbtrAcct></RltdPties>')
      .replace(/<TxsSummry>[\s\S]*?<\/TxsSummry>/, '');
    const t = parseCamt053(noCreditor).transactions[0]!;
    expect([t.counterpartyName, t.counterpartyIban]).toEqual(['Andere partij', 'NL20XBNK0000009999']);
  });
});

describe('dedupe sequence', () => {
  it('numbers equal keys within a file from 0, in order', () => {
    expect(assignDedupeSequence(['a', 'b', 'a', 'a', 'c', 'b'])).toEqual([0, 0, 1, 2, 0, 1]);
  });

  it('the key material contains account, date, signed amount and counter account', () => {
    expect(dedupeKeyMaterial('nl61 test 0001 2345 67', { bookingDate: '2025-01-02', amountCents: -2256, counterpartyIban: 'nl90xbnk0000001001' })).toBe(
      'NL61TEST0001234567|2025-01-02|-2256|NL90XBNK0000001001',
    );
    expect(dedupeKeyMaterial('NL61TEST0001234567', { bookingDate: '2025-01-02', amountCents: 5, counterpartyIban: null })).toBe('NL61TEST0001234567|2025-01-02|5|');
    // CAMT does not give a counter account that is not an IBAN.
    expect(dedupeKeyMaterial('NL61TEST0001234567', { bookingDate: '2025-01-02', amountCents: 5, counterpartyIban: '123456789' })).toBe('NL61TEST0001234567|2025-01-02|5|');
  });
});
