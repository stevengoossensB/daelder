import '../helpers/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '../../src/core/sales-invoice';
import { today } from '../../src/core/today';
import { createZip } from '../../src/lib/zip';
import { bookBankTransaction, createBankAccount, createBookingRule, importBankAccounts, importBankFile, listBankAccounts, listBankTransactions, updateBankAccount } from '../../src/services/bank';
import { confirmBankUpToDate, dueBankAccounts, getBankRound } from '../../src/services/bank-round';
import { closeVatQuarter } from '../../src/services/closing';
import { readDocument } from '../../src/services/documents';
import { ingCsv } from '../helpers/bank';
import { camtBytes, dailyFiles } from '../helpers/camt';
import { asOwner, createTenant } from '../helpers/db';

// PLAN.md fase 23: the zip of a bank, a file with several accounts, and the round itself. Invented data only.
const A = 'NL02ABNA0123456789';
const B = 'NL13TEST0123456789';
const DAYS = [
  { date: '2026-11-02', amountCents: 12100, name: 'Klant Alfa' },
  { date: '2026-11-05', amountCents: -2500, name: 'Cloudhost Noord' },
  { date: '2026-11-30', amountCents: 999, name: 'Klant Beta' },
];
const month = (account: string, from: string, to: string, openingCents: number, txs: typeof DAYS) => camtBytes({ account, from, to, openingCents, txs });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T11:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the zip of a bank (B217, B218)', () => {
  it('imports a file per day as one import and keeps the zip', async () => {
    const T = await createTenant('Zip per dag');
    const zip = createZip([...dailyFiles(A, 100_000, DAYS), { name: '__MACOSX/._CAMT053.xml', data: new Uint8Array([1]) }, { name: 'leesmij.pdf', data: new Uint8Array([1]) }]);
    const r = await importBankFile(T.ctx, { filename: 'abn.zip', bytes: zip });
    expect(r).toMatchObject({ format: 'camt053', bankAccountCreated: true, periodStart: '2026-11-02', periodEnd: '2026-11-30', insertedCount: 3, warnings: [] });
    const { meta, bytes } = await readDocument(T.ctx, r.documentId);
    expect(meta).toMatchObject({ kind: 'bank_file', mimeType: 'application/zip', originalFilename: 'abn.zip' });
    expect(Buffer.from(bytes).equals(Buffer.from(zip))).toBe(true);
    // The same transactions from one unpacked file are all known.
    const [first] = dailyFiles(A, 100_000, DAYS);
    expect(await importBankFile(T.ctx, { filename: 'dag.xml', bytes: first!.data })).toMatchObject({ insertedCount: 0, duplicateCount: 1, warnings: [] });
  });

  it('imports nothing when a file is broken, a day is missing or there is no bank file in it', async () => {
    const T = await createTenant('Zip kapot');
    const daily = dailyFiles(A, 100_000, DAYS);
    await expect(importBankAccounts(T.ctx, { filename: 'x.zip', bytes: createZip([daily[0]!, { name: 'kapot.xml', data: new TextEncoder().encode('<Document>') }]) })).rejects.toThrow(/^kapot\.xml: /);
    await expect(importBankAccounts(T.ctx, { filename: 'x.zip', bytes: createZip([daily[0]!, daily[2]!]) })).rejects.toThrow(/sluit niet aan/);
    await expect(importBankAccounts(T.ctx, { filename: 'x.zip', bytes: createZip([{ name: 'foto.jpg', data: new Uint8Array(3) }]) })).rejects.toThrow(/geen bankbestand/);
    await expect(importBankAccounts(T.ctx, { filename: 'x.zip', bytes: createZip([daily[0]!, { name: 'meer.zip', data: createZip(daily) }]) })).rejects.toThrow(/nog een zip/);
    await expect(importBankAccounts(T.ctx, { filename: 'x.zip', bytes: createZip(daily).slice(0, -5) })).rejects.toThrow(/beschadigd/);
    expect((await listBankAccounts(T.ctx)).items).toEqual([]);
    expect((await asOwner('select 1 from documents where administration_id = $1', [T.administrationId])).rowCount).toBe(0);
  });

  it('imports every account on its own; what is wrong with one does not stop the other', async () => {
    const T = await createTenant('Zip meer rekeningen');
    const zip = createZip([...dailyFiles(A, 0, DAYS), { name: 'b.xml', data: month(B, '2026-11-01', '2026-11-30', 500, [DAYS[0]!]) }]);
    const b = await createBankAccount(T.ctx, { iban: B, name: 'Oud' });
    await updateBankAccount(T.ctx, { id: b.id, archived: true });
    const items = await importBankAccounts(T.ctx, { filename: 'alles.zip', bytes: zip });
    expect(items.map((i) => [i.iban, i.result?.insertedCount ?? null, i.error])).toEqual([[A, 3, null], [B, null, 'Deze bankrekening is gearchiveerd.']]);
    await updateBankAccount(T.ctx, { id: b.id, archived: false });
    // Again: the first account has everything, the second one comes in; both point to the same stored zip.
    const again = await importBankAccounts(T.ctx, { filename: 'alles.zip', bytes: zip });
    expect(again.map((i) => [i.result?.insertedCount, i.result?.duplicateCount])).toEqual([[0, 3], [1, 0]]);
    expect(new Set(again.map((i) => i.result?.documentId)).size).toBe(1);
  });

  it('one account per call takes its own statement', async () => {
    const T = await createTenant('Een per keer');
    const xml = camtBytes({ account: B, from: '2026-11-01', to: '2026-11-30', openingCents: 0, txs: [DAYS[0]!] }, { account: A, from: '2026-11-01', to: '2026-11-30', openingCents: 0, txs: DAYS });
    await expect(importBankFile(T.ctx, { filename: 'x.xml', bytes: xml })).rejects.toThrow(/2 rekeningen: NL02ABNA0123456789, NL13TEST0123456789/);
    const a = await createBankAccount(T.ctx, { iban: A, name: 'A' });
    const other = await createBankAccount(T.ctx, { iban: 'NL37INGB0999999902', name: 'C' });
    expect(await importBankFile(T.ctx, { filename: 'x.xml', bytes: xml, bankAccountId: a.id })).toMatchObject({ bankAccountId: a.id, insertedCount: 3 });
    await expect(importBankFile(T.ctx, { filename: 'x.xml', bytes: xml, bankAccountId: other.id })).rejects.toThrow(/niet bij NL37INGB0999999902/);
  });
});

describe('the round', () => {
  it('says until when, how to get the rest, what is missing and what has a proposal', async () => {
    const T = await createTenant('Rondje');
    expect(await getBankRound(T.ctx)).toEqual({ items: [] });
    const october = month(A, '2026-10-01', '2026-10-31', 1000, [{ date: '2026-10-05', amountCents: 500, name: 'Klant' }]);
    const november = month(A, '2026-11-01', '2026-11-30', 1500, [{ date: '2026-11-10', amountCents: -300, name: 'Cloudhost Noord' }]);
    const december = month(A, '2026-12-01', '2026-12-20', 1200, [{ date: '2026-12-15', amountCents: 10, name: 'Cloudhost Noord' }]);
    await importBankFile(T.ctx, { filename: 'okt.xml', bytes: october });
    await importBankFile(T.ctx, { filename: 'dec.xml', bytes: december });
    await createBookingRule(T.ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'cloudhost', action: 'private' });
    const [a] = (await getBankRound(T.ctx)).items;
    expect(a).toMatchObject({
      iban: A,
      updatedThrough: '2026-12-20',
      fileThrough: '2026-12-20',
      missingDays: 8,
      reminder: 'monthly',
      due: null,
      balance: { status: 'mismatch', from: '2026-10-31', to: '2026-11-30', differenceCents: -300 },
      unprocessedCount: 2,
      proposalCount: 1,
      guide: { name: 'ABN AMRO', readable: true },
    });
    // Something is missing: the steps start there.
    expect(a!.guide.steps.join(' ')).toContain('vanaf 31 oktober 2026');

    await importBankFile(T.ctx, { filename: 'nov.xml', bytes: november });
    const [b] = (await getBankRound(T.ctx)).items;
    expect(b).toMatchObject({ balance: { status: 'ok', date: '2026-12-20', balanceCents: 1210 }, unprocessedCount: 3, proposalCount: 2 });
    expect(b!.guide.steps.join(' ')).toContain('vanaf 20 december 2026');
    const [t] = (await listBankTransactions(T.ctx, { status: 'unprocessed' })).items;
    await bookBankTransaction(T.ctx, { id: t!.id, booking: { type: 'private' } });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ unprocessedCount: 2, balance: { status: 'ok' } });
  });

  it('loose files in the wrong order give no lasting difference', async () => {
    const T = await createTenant('Rondje volgorde');
    for (const f of dailyFiles(A, 0, DAYS).reverse()) await importBankFile(T.ctx, { filename: f.name, bytes: f.data });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ balance: { status: 'ok', date: '2026-11-30', balanceCents: 10_599 } });
  });

  it('confirming that nothing happened moves the day, up to yesterday and never back', async () => {
    const T = await createTenant('Rondje bevestigen');
    const acc = await createBankAccount(T.ctx, { iban: B, name: 'Sparen' });
    const id = acc.id;
    await expect(confirmBankUpToDate(T.ctx, { bankAccountId: id })).rejects.toThrow(/Lees eerst een bankbestand/);
    await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv(B, [{ date: '2026-11-20', amountCents: 100 }]) });
    expect((await dueBankAccounts(T.ctx)).map((d) => [d.id, d.updatedThrough, d.due])).toEqual([[id, '2026-11-20', { through: '2026-11-30', vatReturn: null }]]);
    await expect(confirmBankUpToDate(T.ctx, { bankAccountId: id, through: '2026-12-29' })).rejects.toThrow(/vandaag is nog niet voorbij/);
    await expect(confirmBankUpToDate(T.ctx, { bankAccountId: id, through: '2026-11-19' })).rejects.toThrow(/al bijgewerkt t\/m 20 november 2026/);
    expect(await confirmBankUpToDate(T.ctx, { bankAccountId: id })).toEqual({ bankAccountId: id, updatedThrough: '2026-12-28' });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ updatedThrough: '2026-12-28', fileThrough: '2026-11-20', missingDays: 0, due: null });
    expect(await dueBankAccounts(T.ctx)).toEqual([]);
    // The steps still start at the last file.
    expect((await getBankRound(T.ctx)).items[0]!.guide.steps.join(' ')).toContain('vanaf 20 november 2026');
  });

  it('reminds of the VAT return as long as the quarter is open, and not when the reminder is off', async () => {
    const T = await createTenant('Rondje btw');
    const r = await importBankFile(T.ctx, { filename: 'a.xml', bytes: month(A, '2026-07-01', '2026-09-15', 0, []) });
    const due = async () => (await getBankRound(T.ctx)).items[0]!.due;
    vi.setSystemTime(new Date('2026-10-02T10:00:00Z'));
    expect(await due()).toEqual({ through: '2026-09-30', vatReturn: { year: 2026, quarter: 3, dueDate: '2026-10-31' } });
    await updateBankAccount(T.ctx, { id: r.bankAccountId, updateReminder: 'off' });
    expect(await due()).toBeNull();
    await updateBankAccount(T.ctx, { id: r.bankAccountId, updateReminder: 'quarterly' });
    expect(await due()).toMatchObject({ through: '2026-09-30' });
    for (const quarter of [1, 2, 3]) await closeVatQuarter(T.ctx, { year: 2026, quarter }).catch(() => undefined);
    const closed = await asOwner(`select 1 from period_locks where administration_id = $1 and kind = 'vat' and end_date = '2026-09-30'`, [T.administrationId]);
    expect(closed.rowCount).toBe(1);
    expect(await due()).toEqual({ through: '2026-09-30', vatReturn: null });
  });

  it('several files of one day connect, and a file of today does not count today', async () => {
    const T = await createTenant('Rondje zelfde dag');
    const day = '2026-11-02';
    const part = (openingCents: number, amountCents: number, name: string) => month(A, day, day, openingCents, [{ date: day, amountCents, name }]);
    await importBankFile(T.ctx, { filename: 'b.xml', bytes: part(150, 20, 'Klant Beta') });
    await importBankFile(T.ctx, { filename: 'a.xml', bytes: part(100, 50, 'Klant Alfa') });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ balance: { status: 'ok', balanceCents: 170 }, updatedThrough: day });
    vi.useRealTimers();
    const now = today();
    await importBankFile(T.ctx, { filename: 'c.xml', bytes: month(A, '2026-11-03', now, 170, []) });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ updatedThrough: addDays(now, -1), missingDays: 0 });
  });

  it('a file from before the start does not make the start date up to date', async () => {
    const T = await createTenant('Rondje startdatum');
    const acc = await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    await updateBankAccount(T.ctx, { id: acc.id, importStartDate: '2026-12-01' });
    await importBankFile(T.ctx, { filename: 'nov.xml', bytes: month(A, '2026-11-01', '2026-11-30', 0, [{ date: '2026-11-03', amountCents: 600, name: 'Klant' }]) });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ updatedThrough: '2026-11-30', missingDays: 28, unprocessedCount: 0, balance: { status: 'ok', balanceCents: 600 } });
  });

  it('A sees and changes nothing of B', async () => {
    const [T, Other] = [await createTenant('Rondje A'), await createTenant('Rondje B')];
    const r = await importBankFile(Other.ctx, { filename: 'b.xml', bytes: month(A, '2026-07-01', '2026-09-15', 0, [{ date: '2026-07-02', amountCents: 5, name: 'x' }]) });
    expect(await getBankRound(T.ctx)).toEqual({ items: [] });
    expect(await dueBankAccounts(T.ctx)).toEqual([]);
    await expect(confirmBankUpToDate(T.ctx, { bankAccountId: r.bankAccountId })).rejects.toMatchObject({ code: 'not_found' });
    expect((await getBankRound(Other.ctx)).items[0]).toMatchObject({ updatedThrough: '2026-09-15' });
  });
});
