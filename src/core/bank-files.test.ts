import { describe, expect, it } from 'vitest';
import { camtBytes, dailyFiles } from '../../tests/helpers/camt';
import ingCsv from '../../tests/fixtures/bank/ing.csv?raw';
import { parseBankFile, parseBankFiles } from './bank-file';
import { BankFileError } from './bank-statement';

// PLAN.md fase 23: some banks give a zip with a file per day, or one file with several accounts.
const A = 'NL13TEST0123456789';
const B = 'NL61TEST0001234567';
const files = (list: { name: string; data: Uint8Array }[]) => list.map((f) => ({ name: f.name, bytes: f.data }));
const days = [
  { date: '2026-11-02', amountCents: 12100 },
  { date: '2026-11-05', amountCents: -2500 },
  { date: '2026-11-30', amountCents: 999 },
];

describe('parseBankFiles', () => {
  it('joins a file per day into one statement per account, in any order', () => {
    const daily = files(dailyFiles(A, 100_000, days));
    const [s, ...rest] = parseBankFiles(daily);
    expect(rest).toEqual([]);
    expect(s).toMatchObject({ format: 'camt053', accountIban: A, periodStart: '2026-11-02', periodEnd: '2026-11-30', openingBalanceCents: 100_000, closingBalanceCents: 110_599 });
    expect(s!.transactions.map((t) => t.amountCents)).toEqual([12100, -2500, 999]);
    expect(parseBankFiles([daily[2]!, daily[0]!, daily[1]!])).toEqual([s]);
  });

  it('joins statements of the same day by their balances', () => {
    const day = '2026-11-02';
    const first = camtBytes({ account: A, from: day, openingCents: 0, txs: [{ date: day, amountCents: 100 }] });
    const second = camtBytes({ account: A, from: day, openingCents: 100, txs: [{ date: day, amountCents: 50 }] });
    const third = camtBytes({ account: A, from: day, openingCents: 150, txs: [{ date: day, amountCents: -20 }] });
    const [s] = parseBankFiles([third, first, second].map((bytes, i) => ({ name: `${i}.xml`, bytes })));
    expect(s!.transactions.map((t) => t.amountCents)).toEqual([100, 50, -20]);
    expect(s!.closingBalanceCents).toBe(130);
  });

  it('finds the order of a day in which a balance comes back', () => {
    const day = '2026-11-02';
    const file = (openingCents: number, amountCents: number) => ({ name: `${openingCents}${amountCents}.xml`, bytes: camtBytes({ account: A, from: day, openingCents, txs: [{ date: day, amountCents }] }) });
    const [a, b, c, zero] = [file(100, 50), file(150, -50), file(100, 20), file(150, 0)];
    for (const list of [[a, b, c, zero], [c, b, a, zero], [zero, b, c, a], [b, a, zero, c], [c, zero, a, b]]) {
      expect(parseBankFiles(list as { name: string; bytes: Uint8Array }[])[0]).toMatchObject({ openingBalanceCents: 100, closingBalanceCents: 120 });
    }
  });

  it('the same file twice counts once, also when its amounts add up to nothing', () => {
    const day = '2026-11-02';
    const bytes = camtBytes({ account: A, from: day, openingCents: 10_000, txs: [{ date: day, amountCents: 5000 }, { date: day, amountCents: -5000 }] });
    const next = camtBytes({ account: A, from: '2026-11-03', openingCents: 10_000, txs: [{ date: '2026-11-03', amountCents: 1 }] });
    const [s] = parseBankFiles([{ name: 'a.xml', bytes }, { name: 'a (1).xml', bytes }, { name: 'b.xml', bytes: next }, { name: 'b (1).xml', bytes: next }]);
    expect(s!.transactions.map((t) => t.amountCents)).toEqual([5000, -5000, 1]);
  });

  it('refuses more transactions than one import can take', () => {
    const day = '2026-11-02';
    const big = (openingCents: number) => ({ name: `${openingCents}.xml`, bytes: camtBytes({ account: A, from: day, openingCents, txs: Array.from({ length: 10_000 }, () => ({ date: day, amountCents: 1 })) }) });
    expect(() => parseBankFiles([0, 1, 2, 3, 4, 5].map((i) => big(i * 10_000)))).toThrow(/meer dan 50\.000 transacties/);
  });

  it('gives a statement per account, sorted by IBAN, from several files or from one', () => {
    const a = { account: A, from: '2026-11-01', to: '2026-11-30', openingCents: 500, txs: [{ date: '2026-11-03', amountCents: 100 }] };
    const b = { account: B, from: '2026-11-01', to: '2026-11-30', openingCents: -700, txs: [{ date: '2026-11-04', amountCents: -100 }] };
    const together = parseBankFiles([{ name: 'alles.xml', bytes: camtBytes(b, a) }]);
    expect(together.map((s) => [s.accountIban, s.closingBalanceCents])).toEqual([[A, 600], [B, -800]]);
    expect(parseBankFiles([{ name: 'b.xml', bytes: camtBytes(b) }, { name: 'a.xml', bytes: camtBytes(a) }])).toEqual(together);
    // One account per file for whoever expects one statement.
    expect(() => parseBankFile(camtBytes(b, a))).toThrow(/meer dan één rekening/);
  });

  it('reads one ING CSV, and refuses to join it with another file of the account', () => {
    const csv = { name: 'ing.csv', bytes: new TextEncoder().encode(ingCsv) };
    expect(parseBankFiles([csv])).toEqual([parseBankFile(csv.bytes)]);
    expect(() => parseBankFiles([csv, { ...csv, name: 'nog een.csv' }])).toThrow(/meer dan één bestand van rekening/);
  });

  it('refuses everything when a statement is missing or a file cannot be read, and names it', () => {
    const daily = files(dailyFiles(A, 100_000, days));
    expect(() => parseBankFiles([daily[0]!, daily[2]!])).toThrow(/NL13TEST0123456789.*30-11-2026 sluit niet aan/);
    const broken = { name: 'dag-3.xml', bytes: new TextEncoder().encode('<Document>') };
    expect(() => parseBankFiles([daily[0]!, broken])).toThrow(BankFileError);
    expect(() => parseBankFiles([daily[0]!, broken])).toThrow(/^dag-3\.xml: /);
    expect(() => parseBankFiles([])).toThrow(BankFileError);
  });

  it('joins thousands of files quickly', () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ date: new Date(Date.UTC(2020, 0, 1 + (i % 700))).toISOString().slice(0, 10), amountCents: 1 }));
    const daily = files(dailyFiles(A, 0, [...many].sort((x, y) => x.date.localeCompare(y.date)))).reverse();
    const start = performance.now();
    expect(parseBankFiles(daily)[0]!.closingBalanceCents).toBe(3000);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
