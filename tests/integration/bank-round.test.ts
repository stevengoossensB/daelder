import '../helpers/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '../../src/core/sales-invoice';
import { today } from '../../src/core/today';
import { createZip } from '../../src/lib/zip';
import { bookBankTransaction, createBankAccount, createBookingRule, importBankAccounts, importBankFile, listBankAccounts, listBankTransactions, updateBankAccount } from '../../src/services/bank';
import { confirmBankUpToDate, dueBankAccounts, getBankRound } from '../../src/services/bank-round';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { getPeriodStatus } from '../../src/services/reports';
import { ingCsv } from '../helpers/bank';
import { camtBytes, dailyFiles } from '../helpers/camt';
import { asOwner, createTenant } from '../helpers/db';
import { startWith } from '../helpers/opening-balance';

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
      guide: { name: 'ABN AMRO' },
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

  describe('two files with a part of the same day (B246)', () => {
    const day = '2026-11-02';
    const part = (openingCents: number, ...amounts: number[]) => month(A, day, day, openingCents, amounts.map((amountCents) => ({ date: day, amountCents, name: 'Cloudhost Noord' })));
    const read = (ctx: Ctx, bytes: Uint8Array) => importBankFile(ctx, { filename: 'deel.xml', bytes });
    const balance = async (ctx: Ctx) => (await getBankRound(ctx)).items[0]!.balance;
    const later = month(A, '2026-11-03', '2026-11-20', 900, []);
    const maybe = expect.stringMatching(/deel van 02-11-2026.*1 transactie van EUR -0,50 overgeslagen.*kan ook een andere betaling zijn.*saldo van die dag.*die hele dag/);

    it.each([['in order', 0], ['the later one first', 1]])('an equal payment in both, %s: the import warns at once, the round with a later file, and the whole day adds it', async (name, first) => {
      const T = await createTenant(`Rondje dagdeel ${name}`);
      const files = [part(1000, -50), part(950, -50)];
      expect(await read(T.ctx, files[first]!)).toMatchObject({ insertedCount: 1, warnings: [] });
      const second = await read(T.ctx, files[1 - first]!);
      expect(second).toMatchObject({ insertedCount: 0, duplicateCount: 1, warnings: [{ code: 'part_day_duplicate', message: maybe }] });
      // The warning stays with the import.
      const { rows } = await asOwner<{ warnings: unknown }>('select warnings from bank_imports where id = $1', [second.importId]);
      expect(rows[0]!.warnings).toEqual(second.warnings);
      expect(await balance(T.ctx)).toEqual({ status: 'ok', date: day, balanceCents: 950 });
      await read(T.ctx, later);
      expect(await balance(T.ctx)).toEqual({ status: 'mismatch', from: day, to: day, differenceCents: -50 });
      // The same files again repair nothing, a file of the whole day does.
      await read(T.ctx, files[0]!);
      expect(await balance(T.ctx)).toMatchObject({ status: 'mismatch', differenceCents: -50 });
      expect(await read(T.ctx, part(1000, -50, -50))).toMatchObject({ insertedCount: 1, duplicateCount: 1, warnings: [] });
      expect(await balance(T.ctx)).toEqual({ status: 'ok', date: '2026-11-20', balanceCents: 900 });
    });

    it('the zip with both parts adds it too', async () => {
      const T = await createTenant('Rondje dagdeel zip');
      const files = [part(1000, -50), part(950, -50)];
      for (const f of files) await read(T.ctx, f);
      const zip = createZip(files.map((data, i) => ({ name: `deel-${i}.xml`, data })));
      expect(await importBankFile(T.ctx, { filename: 'dag.zip', bytes: zip })).toMatchObject({ insertedCount: 1, duplicateCount: 1, warnings: [] });
      expect(await balance(T.ctx)).toMatchObject({ status: 'ok', balanceCents: 900 });
    });

    it('two different payments give no warning, whatever the order', async () => {
      for (const order of [[0, 1], [1, 0]]) {
        const T = await createTenant(`Rondje dagdeel anders ${order.join('')}`);
        const files = [part(1000, -50), part(950, -70)];
        for (const i of order) expect(await read(T.ctx, files[i]!)).toMatchObject({ insertedCount: 1, warnings: [] });
        expect(await balance(T.ctx)).toMatchObject({ status: 'ok', balanceCents: 880 });
      }
    });

    it('a balance that comes back to an earlier value: the round is right about complete files, the import says it may be a duplicate', async () => {
      const T = await createTenant('Rondje dagdeel terug');
      expect((await read(T.ctx, part(100_000, 3000, -5000, 5000))).warnings).toEqual([]);
      expect(await read(T.ctx, part(103_000, -5000))).toMatchObject({ insertedCount: 0, duplicateCount: 1, warnings: [{ code: 'part_day_duplicate' }] });
      expect(await balance(T.ctx)).toEqual({ status: 'ok', date: day, balanceCents: 103_000 });
    });

    it('the same file again gives no warning', async () => {
      const T = await createTenant('Rondje dagdeel zelfde');
      for (const n of [1, 0]) expect(await read(T.ctx, part(1000, -50))).toMatchObject({ insertedCount: n, warnings: [] });
    });

    it('a part read a second time is not held for another payment', async () => {
      const T = await createTenant('Rondje dagdeel opnieuw');
      const files = [part(1000, -50), part(950, -70)];
      for (const f of files) expect(await read(T.ctx, f)).toMatchObject({ insertedCount: 1, warnings: [] });
      expect(await read(T.ctx, files[1]!)).toMatchObject({ insertedCount: 0, duplicateCount: 1, warnings: [] });
    });

    it('a file from before the start date shares no day with the files after it', async () => {
      const T = await createTenant('Rondje dagdeel start');
      const acc = await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
      await updateBankAccount(T.ctx, { id: acc.id, importStartDate: day });
      // Only the closing balance of October is kept, on the first day.
      await read(T.ctx, month(A, '2026-10-01', '2026-11-01', 1100, [{ date: '2026-10-05', amountCents: -100, name: 'Huur' }]));
      const first = { date: day, amountCents: -50, name: 'Cloudhost Noord' };
      expect(await read(T.ctx, month(A, day, '2026-11-10', 1000, [first]))).toMatchObject({ insertedCount: 1, warnings: [] });
      // A longer file from the same day on has the payment of the first day too.
      expect(await read(T.ctx, month(A, day, '2026-11-20', 1000, [first, { date: '2026-11-15', amountCents: -80, name: 'Klant Beta' }]))).toMatchObject({ insertedCount: 1, duplicateCount: 1, warnings: [] });
    });

    it('a file that ends on a day without a transaction of that day leaves the check of that day on', async () => {
      const T = await createTenant('Rondje dagdeel ochtend');
      // Downloaded on the morning of the second day.
      expect((await read(T.ctx, month(A, '2026-11-01', day, 1000, [{ date: '2026-11-01', amountCents: -50, name: 'Huur' }]))).warnings).toEqual([]);
      // A transaction of that day that came from elsewhere.
      await read(T.ctx, part(5000, -30));
      expect((await read(T.ctx, part(950, -70))).warnings.map((w) => w.code)).toEqual(['stored_balance_mismatch']);
    });

    it('a file of more days that shares a day is still checked against what is stored', async () => {
      const T = await createTenant('Rondje dagdeel lang');
      await read(T.ctx, part(1000, -50));
      const long = month(A, day, '2026-11-20', 950, [{ date: day, amountCents: -70, name: 'Klant Alfa' }, { date: '2026-11-15', amountCents: -80, name: 'Klant Beta' }]);
      expect((await read(T.ctx, long)).warnings.map((w) => w.code)).toEqual(['stored_balance_mismatch']);
    });

    it('a period that is missing before two files that share a day is still named', async () => {
      const T = await createTenant('Rondje dagdeel gat');
      await read(T.ctx, month(A, '2026-09-01', '2026-09-10', 2000, [{ date: '2026-09-05', amountCents: -100, name: 'Huur' }]));
      // 11 to 30 September is never read. Nothing happened on 31 October.
      expect((await read(T.ctx, month(A, '2026-10-01', '2026-10-31', 1000, [{ date: '2026-10-05', amountCents: -100, name: 'Huur' }]))).warnings.map((w) => w.code)).toEqual(['continuity_mismatch']);
      expect((await read(T.ctx, month(A, '2026-10-31', '2026-11-30', 900, [{ date: '2026-11-05', amountCents: -50, name: 'Huur' }]))).warnings.map((w) => w.code)).toEqual(['continuity_mismatch']);
    });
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

describe('the balance of the bank against the ledger (B230)', () => {
  const ledgerOf = async (ctx: Ctx) => (await getBankRound(ctx)).items[0]!.ledger;
  const bookAll = async (ctx: Ctx) => {
    for (const t of (await listBankTransactions(ctx, { status: 'unprocessed' })).items) await bookBankTransaction(ctx, { id: t.id, booking: { type: 'private' } });
  };
  const january = month(A, '2026-01-01', '2026-01-31', 1000, [{ date: '2026-01-05', amountCents: 500, name: 'Klant' }, { date: '2026-01-20', amountCents: -200, name: 'Cloudhost Noord' }]);

  it('without an opening balance the files connect and the ledger does not: it points at the start', async () => {
    const T = await createTenant('Saldo zonder begin');
    await importBankFile(T.ctx, { filename: 'jan.xml', bytes: january });
    const expected = { status: 'mismatch', date: '2026-01-31', bankCents: 1300, differenceCents: 1000, since: 'start', firstDay: '2026-01-01', advice: expect.stringContaining('Instellingen, Boekhouding importeren') };
    expect(await ledgerOf(T.ctx)).toEqual({ ...expected, ledgerCents: 0, unbookedCents: 300 });
    await bookAll(T.ctx);
    expect(await ledgerOf(T.ctx)).toEqual({ ...expected, ledgerCents: 300, unbookedCents: 0 });
    expect((await getBankRound(T.ctx)).items[0]!.balance).toEqual({ status: 'ok', date: '2026-01-31', balanceCents: 1300 });
  });

  it('with the right opening balance it agrees, also while transactions are not booked yet', async () => {
    const T = await createTenant('Saldo met begin');
    await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    await startWith(T.ctx, 2026, { '1000': 1000, '0500': -1000 });
    await importBankFile(T.ctx, { filename: 'jan.xml', bytes: january });
    expect(await ledgerOf(T.ctx)).toEqual({ status: 'ok', date: '2026-01-31', ledgerCents: 1000, unbookedCents: 300 });
    await bookAll(T.ctx);
    expect(await ledgerOf(T.ctx)).toEqual({ status: 'ok', date: '2026-01-31', ledgerCents: 1300, unbookedCents: 0 });
  });

  it('a wrong opening balance: says that it cannot be changed any more', async () => {
    const T = await createTenant('Saldo fout begin');
    await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    await startWith(T.ctx, 2026, { '1000': 900, '0500': -900 });
    await importBankFile(T.ctx, { filename: 'jan.xml', bytes: january });
    expect(await ledgerOf(T.ctx)).toMatchObject({ status: 'mismatch', differenceCents: 100, since: 'start', firstDay: '2026-01-01', advice: expect.stringContaining('kan niet meer worden gewijzigd') });
  });

  it('a first month that is missing after the opening balance shows, and is gone once it is read', async () => {
    const T = await createTenant('Saldo eerste maand');
    await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    await startWith(T.ctx, 2026, { '1000': 1000, '0500': -1000 });
    await importBankFile(T.ctx, { filename: 'feb.xml', bytes: month(A, '2026-02-01', '2026-02-28', 1300, []) });
    expect(await ledgerOf(T.ctx)).toMatchObject({ status: 'mismatch', differenceCents: 300, since: 'start', firstDay: '2026-02-01', advice: expect.stringContaining('Lees eerst de eerdere bankbestanden in') });
    await importBankFile(T.ctx, { filename: 'jan.xml', bytes: january });
    expect(await ledgerOf(T.ctx)).toMatchObject({ status: 'ok', date: '2026-02-28' });
  });

  it('transactions from before an opening balance that came later are in that balance', async () => {
    const T = await createTenant('Saldo begin later');
    await importBankFile(T.ctx, { filename: 'dec.xml', bytes: month(A, '2025-12-01', '2025-12-31', 600, [{ date: '2025-12-10', amountCents: 400, name: 'Klant' }]) });
    await startWith(T.ctx, 2026, { '1000': 1000, '0500': -1000 });
    // The files end before the bookkeeping starts: nothing to compare yet.
    expect(await ledgerOf(T.ctx)).toEqual({ status: 'unknown' });
    await importBankFile(T.ctx, { filename: 'jan.xml', bytes: january });
    expect(await ledgerOf(T.ctx)).toEqual({ status: 'ok', date: '2026-01-31', ledgerCents: 1000, unbookedCents: 300 });
  });

  it('is unknown as long as the files do not connect, or have no balance', async () => {
    const T = await createTenant('Saldo onbekend');
    await importBankFile(T.ctx, { filename: 'jan.xml', bytes: january });
    await importBankFile(T.ctx, { filename: 'mrt.xml', bytes: month(A, '2026-03-01', '2026-03-31', 5000, []) });
    expect((await getBankRound(T.ctx)).items[0]).toMatchObject({ balance: { status: 'mismatch' }, ledger: { status: 'unknown' } });
  });

  it('closing a quarter and a year shows the difference and is still allowed', async () => {
    const T = await createTenant('Saldo afsluiten');
    await importBankFile(T.ctx, { filename: 'q1.xml', bytes: month(A, '2025-01-01', '2025-06-10', 1000, [{ date: '2025-02-03', amountCents: 500, name: 'Klant' }]) });
    const [account] = (await listBankAccounts(T.ctx)).items;
    await bookAll(T.ctx);
    // Also when the account is archived.
    await updateBankAccount(T.ctx, { id: account!.id, archived: true });
    const status = await getPeriodStatus(T.ctx, { year: 2025 });
    const known = { bankAccountId: account!.id, iban: A, archived: true, ledgerCents: 500, unbookedCents: 0 };
    expect(status.quarters[0]!.bankBalances).toEqual([
      { ...known, name: account!.name, date: '2025-03-31', bankCents: 1500, differenceCents: 1000, cause: { since: 'start', firstDay: '2025-01-01', advice: expect.stringContaining('beginbalans') } },
    ]);
    // The files end on 10 June: the user compares with the statement.
    expect(status.quarters[1]!.bankBalances).toMatchObject([{ ...known, date: '2025-06-30', bankCents: null, differenceCents: null, cause: null }]);
    expect(status.bankBalances).toMatchObject([{ ...known, date: '2025-12-31', bankCents: null, differenceCents: null, cause: null }]);

    for (const quarter of [1, 2, 3, 4]) expect((await closeVatQuarter(T.ctx, { year: 2025, quarter })).closed).toBe(true);
    await closeFiscalYear(T.ctx, { year: 2025 });
    expect(await getPeriodStatus(T.ctx, { year: 2025 })).toMatchObject({ yearClosed: { closedAt: expect.any(String) }, bankBalances: [known] });
  });

  it('the year has the balance too, and a period that is not over or before the start has none', async () => {
    const T = await createTenant('Saldo jaar');
    await createBankAccount(T.ctx, { iban: A, name: 'Zakelijk' });
    await startWith(T.ctx, 2025, { '1000': 900, '0500': -900 });
    await importBankFile(T.ctx, { filename: 'jaar.xml', bytes: month(A, '2025-01-01', '2026-01-15', 1000, []) });
    expect((await getPeriodStatus(T.ctx, { year: 2025 })).bankBalances).toMatchObject([{ date: '2025-12-31', ledgerCents: 900, bankCents: 1000, differenceCents: 100, cause: { since: 'start' } }]);
    const empty = async (year: number) => {
      const s = await getPeriodStatus(T.ctx, { year });
      return [...s.quarters, s].map((p) => p.bankBalances.length);
    };
    expect(await empty(2024)).toEqual([0, 0, 0, 0, 0]);
    expect(await empty(2026)).toEqual([1, 1, 1, 0, 0]);
  });

  it('an account with a file and no transactions is not left out when the balance is unknown', async () => {
    const T = await createTenant('Saldo stil');
    await importBankFile(T.ctx, { filename: 'q1.xml', bytes: month(A, '2025-01-01', '2025-04-10', 1000, []) });
    const status = await getPeriodStatus(T.ctx, { year: 2025 });
    expect(status.quarters.map((q) => q.bankBalances.map((b) => [b.ledgerCents, b.bankCents]))).toEqual([[[0, 1000]], [[0, null]], [[0, null]], [[0, null]]]);
    // Only the day before its first file is known: that is the balance it opens with.
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).quarters.map((q) => q.bankBalances.length)).toEqual([0, 0, 0, 1]);
  });

  it('A sees nothing of the balances of B', async () => {
    const [T, Other] = [await createTenant('Saldo A'), await createTenant('Saldo B')];
    await importBankFile(Other.ctx, { filename: 'jan.xml', bytes: january });
    expect((await getPeriodStatus(T.ctx, { year: 2026 })).quarters.flatMap((q) => q.bankBalances)).toEqual([]);
    expect((await getPeriodStatus(Other.ctx, { year: 2026 })).quarters[0]!.bankBalances).toHaveLength(1);
  });
});
