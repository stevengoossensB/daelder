import '../helpers/storage';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { MANIFEST_VERSION, requireRecentBackup, sha256 } from '../../src/db/backup';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, listFiscalYearClosings, listVatReturns, setVatReturnFiledOn } from '../../src/services/closing';
import { reverseJournalEntry } from '../../src/services/journal';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { type ReopenInput, reopenInTransaction, reopenPeriod } from '../../src/services/reopen';
import { getBalanceSheet, getPeriodStatus, getProfitAndLoss, getTrialBalance, getVatReport, getYearOverview } from '../../src/services/reports';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction, ownerUrl, vatCodeId } from '../helpers/db';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';

// docs/voorstel-heropenen.md: reopening a fiscal year or a VAT quarter as the owner role. Nothing in the
// ledger is changed or removed: the closing entry is reversed and the lock is marked as released.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const IBAN = 'NL13TEST0123456789';
const BANK = [
  { date: '2024-03-05', amountCents: 12100, name: 'Klant BV', iban: 'NL02XBNK0000000001', description: 'Betaling' },
  { date: '2024-06-10', amountCents: -5000, name: 'Eigen rekening', iban: 'NL02XBNK0000000003', description: 'Opname' },
];
/** The forgotten statement line of December: bank charges without VAT. */
const FORGOTTEN = { date: '2024-12-20', amountCents: -1000, name: 'Bank', iban: 'NL02XBNK0000000009', description: 'Kosten' };

const emailOf = (t: Tenant) => `${t.userId}@example.test`;
const appCtx = (t: Tenant) => ({ userId: t.userId, administrationId: t.administrationId });

async function withOwner<T>(fn: (db: ReturnType<typeof ownerDb>['db']) => Promise<T>): Promise<T> {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await fn(db);
  } finally {
    await close();
  }
}

function reopen(t: Tenant, target: ReopenInput['target'], opts: Partial<ReopenInput> & { confirm?: boolean } = {}) {
  const { confirm = true, ...rest } = opts;
  return withOwner((db) => reopenPeriod(db, { administrationId: t.administrationId, email: emailOf(t), reason: 'Bankbestand december vergeten', target, ...rest }, { confirm }));
}

async function balance(t: Tenant, code: string, to = '2024-12-31'): Promise<number> {
  const r = await asOwner<{ s: string }>(
    `select coalesce(sum(l.amount_cents), 0)::text as s from journal_lines l
       join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
       join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      where l.administration_id = $1 and a.code = $2 and e.date <= $3::date`,
    [t.administrationId, code, to],
  );
  return Number(r.rows[0]!.s);
}

async function closeQuarters(t: Tenant, year: number, quarters = [1, 2, 3, 4]) {
  for (const quarter of quarters) await closeVatQuarter(t.ctx, { year, quarter });
}

/** An administration with a 2024 that has revenue, VAT, bank and private bookings; nothing closed yet. */
async function bookedYear(name: string): Promise<Tenant> {
  const t = await createTenant(name);
  await completeSeller(t.ctx);
  const customer = await dutchCustomer(t.ctx);
  const invoice = await finalInvoice(t.ctx, customer.id, { invoiceDate: '2024-02-10', amountCents: 100099 });
  const imp = await importBankFile(t.ctx, { filename: 'bank.csv', bytes: ingCsv(IBAN, BANK) });
  const txs = (await listBankTransactions(t.ctx, { bankAccountId: imp.bankAccountId, status: 'all' })).items;
  await bookBankTransaction(t.ctx, { id: txs.find((x) => x.amountCents === 12100)!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: invoice.id }] } });
  await bookBankTransaction(t.ctx, { id: txs.find((x) => x.amountCents === -5000)!.id, booking: { type: 'private' } });
  return t;
}

/** The reports of 2024 that must be the same after reopening and closing again without a change. */
async function reports(t: Tenant) {
  const period = { year: 2024 };
  return {
    pl: await getProfitAndLoss(t.ctx, period),
    vat: await getVatReport(t.ctx, period),
    balance: await getBalanceSheet(t.ctx, { date: '2024-12-31' }),
    nextYear: await getBalanceSheet(t.ctx, { date: '2025-01-01' }),
    trial: (await getTrialBalance(t.ctx, { ...period, view: 'as_booked' })).items.map((a) => ({ code: a.code, closing: a.closingBalanceCents })),
  };
}

describe('reopening a fiscal year', () => {
  let T: Tenant;
  let closedReports: Awaited<ReturnType<typeof reports>>;
  let originalEntry: string;

  beforeAll(async () => {
    T = await bookedYear('Heropenen jaar BV');
    await closeQuarters(T, 2024);
    const c = await closeFiscalYear(T.ctx, { year: 2024 });
    originalEntry = c.journalEntryId!;
    closedReports = await reports(T);
  });

  it('without confirm it shows what would happen and changes nothing', async () => {
    const count = async () => (await asOwner<{ n: number; next: number }>(`select (select count(*)::int from journal_entries where administration_id = $1) as n, (select next_value::int from number_sequences where administration_id = $1 and kind = 'journal_entry') as next`, [T.administrationId])).rows[0];
    const before = await count();
    const r = await reopen(T, { kind: 'year', year: 2024 }, { confirm: false });
    expect(r).toMatchObject({ confirmed: false, label: 'Boekjaar 2024' });
    expect(r.accounts).toContainEqual(expect.objectContaining({ code: '8000', beforeCents: 0, afterCents: -100099 }));
    expect(r.accounts).toContainEqual(expect.objectContaining({ code: '0520', beforeCents: 0, afterCents: 5000 }));
    expect(await count()).toEqual(before);
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).yearClosed).not.toBeNull();
    expect((await asOwner(`select 1 from audit_log where administration_id = $1 and action = 'fiscal_year.reopen'`, [T.administrationId])).rowCount).toBe(0);
  });

  it('the forgotten bank file is refused while the year is closed (B40)', async () => {
    await expect(importBankFile(T.ctx, { filename: 'dec.csv', bytes: ingCsv(IBAN, [FORGOTTEN]) })).rejects.toThrow(/heropen de periode/);
  });

  it('reverses the closing entry on 31-12, releases the lock and records who, when and why', async () => {
    const r = await reopen(T, { kind: 'year', year: 2024 });
    expect(r.confirmed).toBe(true);
    expect(r.reversal).toMatchObject({ date: '2024-12-31' });
    // Back to the balances from before the closing.
    expect(await balance(T, '8000')).toBe(-100099);
    expect(await balance(T, '0520')).toBe(5000);
    expect(await balance(T, '0500')).toBe(0);

    const entries = await asOwner<{ id: string; reverses: string | null; date: string }>(
      `select id, reverses_entry_id as reverses, date::text from journal_entries where administration_id = $1 and source_type = 'year_close' order by entry_no`,
      [T.administrationId],
    );
    expect(entries.rows.map((e) => [e.reverses, e.date])).toEqual([[null, '2024-12-31'], [originalEntry, '2024-12-31']]);
    const lock = await asOwner(`select released_at is not null as released, released_by_user_id from period_locks where administration_id = $1 and kind = 'full'`, [T.administrationId]);
    expect(lock.rows).toEqual([{ released: true, released_by_user_id: T.userId }]);
    const audit = await asOwner(`select actor_user_id, source, entity_type, summary from audit_log where administration_id = $1 and action = 'fiscal_year.reopen'`, [T.administrationId]);
    expect(audit.rows).toEqual([{ actor_user_id: T.userId, source: 'system', entity_type: 'fiscal_year_closing', summary: expect.objectContaining({ year: 2024, reason: 'Bankbestand december vergeten' }) }]);
  });

  it('the year is open again, its VAT quarters stay closed, and the reports agree', async () => {
    const s = await getPeriodStatus(T.ctx, { year: 2024 });
    expect(s.yearClosed).toBeNull();
    expect(s.quarters.map((q) => [q.vatLocked, q.fullLocked])).toEqual(Array(4).fill([true, false]));
    expect(s.reopenings).toEqual([expect.objectContaining({ kind: 'year', quarter: null, reason: 'Bankbestand december vergeten', reopenedBy: 'Heropenen jaar BV' })]);
    expect((await listFiscalYearClosings(T.ctx)).items).toEqual([]);
    const now = await reports(T);
    // The closing entry and its reversal are no result, and the VAT did not change.
    expect(now.pl).toEqual(closedReports.pl);
    expect(now.vat).toEqual(closedReports.vat);
    expect(now.balance).toMatchObject({ balanced: true, assetsCents: closedReports.balance.assetsCents, resultCents: closedReports.pl.resultCents });
    expect(now.nextYear).toMatchObject({ balanced: true, priorYearsResultCents: closedReports.pl.resultCents, currentYearResultCents: 0 });
    expect((await getYearOverview(T.ctx, { year: 2024 })).periodStatus.yearClosed).toBeNull();
  });

  it('a VAT booking in the reopened year is still refused', async () => {
    const v21 = await vatCodeId(T.administrationId, 'I21');
    const d = await createManualEntryDraft(T.ctx, {
      date: '2024-11-01',
      description: 'Bon met btw',
      lines: [
        { ledgerAccountId: await accountId(T.administrationId, '4200'), amountCents: 10000, vatCodeId: v21 },
        { ledgerAccountId: await accountId(T.administrationId, '1400'), amountCents: 2100, vatCodeId: v21 },
        { ledgerAccountId: await accountId(T.administrationId, '0510'), amountCents: -12100 },
      ],
    });
    await expect(postManualEntry(T.ctx, { id: d.id })).rejects.toThrow(/btw-periode/);
  });

  it('refuses to reopen a year that is already open', async () => {
    await expect(reopen(T, { kind: 'year', year: 2024 })).rejects.toThrow(/niet afgesloten/);
  });

  it('closing again without a change gives exactly the same balances and reports', async () => {
    const again = await closeFiscalYear(T.ctx, { year: 2024 });
    expect(again.journalEntryId).not.toBe(originalEntry);
    expect(await reports(T)).toEqual(closedReports);
    expect((await listFiscalYearClosings(T.ctx)).items).toEqual([expect.objectContaining({ year: 2024, resultCents: again.resultCents, journalEntryId: again.journalEntryId })]);
    // The history stays visible after closing again.
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).reopenings).toHaveLength(1);
  });

  it('a second time: the forgotten bank file can be imported, booked on its own date, and the year closed again', async () => {
    await reopen(T, { kind: 'year', year: 2024 });
    const imp = await importBankFile(T.ctx, { filename: 'dec.csv', bytes: ingCsv(IBAN, [FORGOTTEN]) });
    await expect(closeFiscalYear(T.ctx, { year: 2024 })).rejects.toThrow(/1 onverwerkte banktransactie/);
    const [tx] = (await listBankTransactions(T.ctx, { bankAccountId: imp.bankAccountId, status: 'unprocessed' })).items;
    await bookBankTransaction(T.ctx, { id: tx!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '4200') } });
    const closed = await closeFiscalYear(T.ctx, { year: 2024 });
    const before = closedReports.pl.resultCents;
    expect(closed.resultCents).toBe(before - 1000);
    expect((await getProfitAndLoss(T.ctx, { year: 2024 })).resultCents).toBe(before - 1000);
    for (const code of ['8000', '4200', '0520']) expect(await balance(T, code), code).toBe(0);
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).reopenings).toHaveLength(2);
    // And the year is closed for good again.
    const err = await inAppTransaction(appCtx(T), async (c) => {
      await c.query(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 990001, '2024-07-01', '2024-07-01', 'raw', 'manual', 'system')`, [T.administrationId]);
    });
    expect(err?.message).toMatch(/Period of 2024-07-01 is closed/);
  });
});

describe('conditions for reopening a year', () => {
  it('only the last closed year, and an empty year without closing entry', async () => {
    const T = await createTenant('Twee jaren BV');
    for (const y of [2023, 2024]) {
      await closeQuarters(T, y);
      await closeFiscalYear(T.ctx, { year: y });
    }
    await expect(reopen(T, { kind: 'year', year: 2023 })).rejects.toThrow(/eerst boekjaar 2024/);
    const r = await reopen(T, { kind: 'year', year: 2024 });
    expect(r.reversal).toBeNull();
    await expect(reopen(T, { kind: 'year', year: 2023 })).resolves.toMatchObject({ confirmed: true });
    await expect(closeFiscalYear(T.ctx, { year: 2024 })).resolves.toMatchObject({ year: 2024 });
  });

  it('never an imported year (B33), also not with raw SQL as the owner', async () => {
    const T = await createTenant('Import BV');
    await importAuditfile(T.ctx, miniXaf({ startDate: '2025-01-01', opening: [['1300', 2000], ['0500', -2000]], txs: [{ date: '2025-04-10', lines: [['1300', 10000, 'A'], ['8000', -10000]] }] }), 'heropenen.xaf');
    await closeFiscalYear(T.ctx, { year: 2025 });
    await expect(reopen(T, { kind: 'year', year: 2025 })).rejects.toThrow(/geïmporteerd/);
    await expect(asOwner(`update fiscal_year_closings set reopened_at = now(), reopened_by_user_id = $2, reopen_reason = 'x' where administration_id = $1`, [T.administrationId, T.userId])).rejects.toThrow(/imported ledger history/);
  });

  it('needs a reason, an owner of this administration, and refuses a full lock that is not a year closing', async () => {
    const T = await createTenant('Voorwaarden BV');
    const viewer = await createTenant('Kijker', 'viewer');
    const target = { kind: 'year', year: 2024 } as const;
    await expect(reopen(T, target)).rejects.toThrow(/niet afgesloten/);
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2023-01-01', '2024-12-31')`, [T.administrationId]);
    await expect(reopen(T, target)).rejects.toThrow(/niet afgesloten via een jaarafsluiting/);
    await expect(asOwner(`update period_locks set released_at = now(), released_by_user_id = 'x' where administration_id = $1`, [T.administrationId])).rejects.toThrow(/together with its closing/);
    await expect(reopen(T, target, { reason: '  ' })).rejects.toThrow(/reden/);
    await expect(reopen(T, target, { email: 'niemand@example.test' })).rejects.toThrow(/geen eigenaar/);
    await expect(reopen(T, target, { email: emailOf(viewer) })).rejects.toThrow(/geen eigenaar/);
    await expect(reopen(viewer, target)).rejects.toThrow(/geen eigenaar/);
  });

  it('reopens only the named administration', async () => {
    const A = await createTenant('Heropen A');
    const B = await createTenant('Heropen B');
    for (const t of [A, B]) {
      await closeQuarters(t, 2024);
      await closeFiscalYear(t.ctx, { year: 2024 });
    }
    await expect(reopen(A, { kind: 'year', year: 2024 }, { administrationId: B.administrationId })).rejects.toThrow(/geen eigenaar/);
    await reopen(A, { kind: 'year', year: 2024 });
    expect((await getPeriodStatus(A.ctx, { year: 2024 })).yearClosed).toBeNull();
    const b = await getPeriodStatus(B.ctx, { year: 2024 });
    expect(b.yearClosed).not.toBeNull();
    expect(b.reopenings).toEqual([]);
  });
});

describe('reopening a VAT quarter', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await bookedYear('Heropenen kwartaal BV');
    await closeQuarters(T, 2024, [1, 2]);
  });

  it('needs the confirmation that the return was not filed, and only the last closed quarter', async () => {
    await expect(reopen(T, { kind: 'quarter', year: 2024, quarter: 2 })).rejects.toThrow(/--not-filed/);
    await expect(reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { notFiled: true })).rejects.toThrow(/eerst Q2 2024/);
    await expect(reopen(T, { kind: 'quarter', year: 2024, quarter: 3 }, { notFiled: true })).rejects.toThrow(/niet afgesloten/);
  });

  it('puts the VAT back on its accounts, keeps the old return, and the quarter closes again with a new one', async () => {
    const first = await getVatQuarter(T.ctx, { year: 2024, quarter: 1 });
    const report = await getVatReport(T.ctx, { year: 2024, quarter: 1 });
    const settled = await balance(T, '1550');
    await reopen(T, { kind: 'quarter', year: 2024, quarter: 2 }, { notFiled: true });
    await reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { notFiled: true });
    for (const [code, cents] of [['1500', -21021], ['1550', 0], ['4930', 0]] as const) expect(await balance(T, code), code).toBe(cents);

    const open = await getVatQuarter(T.ctx, { year: 2024, quarter: 1 });
    expect(open).toMatchObject({ closed: false, canClose: true, vatReturnId: null, payableCents: first.payableCents, roundingCents: first.roundingCents });
    expect(await getVatReport(T.ctx, { year: 2024, quarter: 1 })).toEqual(report);
    expect((await listVatReturns(T.ctx)).items).toEqual([]);
    // The filing date of the expired return cannot be set any more.
    await expect(setVatReturnFiledOn(T.ctx, { vatReturnId: first.vatReturnId!, filedOn: '2024-04-20' })).rejects.toThrow(/niet gevonden/);

    // A second invoice in the quarter, then close again.
    await finalInvoice(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Tweede Klant BV' })).id, { invoiceDate: '2024-03-20', amountCents: 10000 });
    const again = await closeVatQuarter(T.ctx, { year: 2024, quarter: 1 });
    expect(again.vatReturnId).not.toBe(first.vatReturnId);
    expect(again.payableCents).toBe(23100);
    expect((await getVatQuarter(T.ctx, { year: 2024, quarter: 1 })).journalEntryId).toBe(again.journalEntryId);
    expect(await balance(T, '1500')).toBe(0);
    expect(await balance(T, '1550')).toBe(settled - 2100);
    const s = await getPeriodStatus(T.ctx, { year: 2024 });
    expect(s.quarters[0]).toMatchObject({ vatLocked: true, vatReturn: { id: again.vatReturnId, payableCents: 23100 } });
    expect(s.reopenings.map((r) => [r.kind, r.quarter])).toEqual([['quarter', 2], ['quarter', 1]]);
  });

  it('shows the bookings on Btw-afdracht after the quarter: a payment means the return was filed', async () => {
    const d = await createManualEntryDraft(T.ctx, {
      date: '2024-04-25',
      description: 'Betaling btw Q1',
      lines: [
        { ledgerAccountId: await accountId(T.administrationId, '1550'), amountCents: 23100 },
        { ledgerAccountId: await accountId(T.administrationId, '0510'), amountCents: -23100 },
      ],
    });
    await postManualEntry(T.ctx, { id: d.id });
    const r = await reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { confirm: false });
    expect(r.notes[0]).toMatch(/--not-filed/);
    expect(r.settlementEntries).toEqual([expect.objectContaining({ date: '2024-04-25', description: 'Betaling btw Q1', amountCents: 23100 })]);
  });

  it('refuses a filed return and names the two routes, and the database refuses it too', async () => {
    const { vatReturnId } = await getVatQuarter(T.ctx, { year: 2024, quarter: 1 });
    await setVatReturnFiledOn(T.ctx, { vatReturnId: vatReturnId!, filedOn: '2024-04-20' });
    const e = await reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { notFiled: true }).catch((x: Error) => x.message);
    expect(e).toMatch(/ingediend op 20-04-2024/);
    expect(e).toMatch(/volgende aangifte/);
    expect(e).toMatch(/suppletie/i);
    await expect(asOwner(`update vat_returns set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'x' where id = $1`, [vatReturnId])).rejects.toThrow(/filed VAT return cannot be reopened/);
  });

  it('refuses a quarter of a closed year: first the year', async () => {
    const U = await createTenant('Eerst het jaar BV');
    await closeQuarters(U, 2024);
    await closeFiscalYear(U.ctx, { year: 2024 });
    await expect(reopen(U, { kind: 'quarter', year: 2024, quarter: 4 }, { notFiled: true })).rejects.toThrow(/eerst boekjaar 2024/);
    await reopen(U, { kind: 'year', year: 2024 });
    await expect(reopen(U, { kind: 'quarter', year: 2024, quarter: 4 }, { notFiled: true })).resolves.toMatchObject({ confirmed: true, reversal: null });
    await expect(closeFiscalYear(U.ctx, { year: 2024 })).rejects.toThrow(/Q4 2024/);
  });
});

describe('year and quarter together', () => {
  it('reopen the year and Q4, add an invoice, close both, and once more without a change', async () => {
    const T = await bookedYear('Samen BV');
    await closeQuarters(T, 2024);
    const key = 'sluit-2024';
    const first = await closeFiscalYear(T.ctx, { year: 2024, idempotencyKey: key });
    const both = async () => {
      await reopen(T, { kind: 'year', year: 2024 });
      await reopen(T, { kind: 'quarter', year: 2024, quarter: 4 }, { notFiled: true });
    };
    await both();
    // The old answer to this key no longer holds.
    await expect(closeFiscalYear(T.ctx, { year: 2024, idempotencyKey: key })).rejects.toThrow(/nieuwe sleutel/);
    await finalInvoice(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Decemberklant BV' })).id, { invoiceDate: '2024-12-10', amountCents: 5555 });
    const q4 = await closeVatQuarter(T.ctx, { year: 2024, quarter: 4 });
    // 55,55 x 21% = 11,67 (rounded per invoice); the return says 11.
    expect(q4).toMatchObject({ payableCents: 1100, roundingCents: -67 });
    const closed = await closeFiscalYear(T.ctx, { year: 2024 });
    expect(closed.resultCents).toBe(first.resultCents + 5555 + 67);
    for (const code of ['8000', '4930', '0520', '1500']) expect(await balance(T, code), code).toBe(0);
    expect(await balance(T, '0500')).toBe(-(closed.resultCents - 5000));
    const before = await reports(T);
    expect(before.balance).toMatchObject({ balanced: true, resultCents: 0 });
    await both();
    await closeVatQuarter(T.ctx, { year: 2024, quarter: 4 });
    await closeFiscalYear(T.ctx, { year: 2024 });
    expect(await reports(T)).toEqual(before);
  });
});

describe('the database guards reopening', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await bookedYear('Bewaking BV');
    await closeQuarters(T, 2024);
    await closeFiscalYear(T.ctx, { year: 2024 });
  });

  /** Raw SQL as the owner role in one transaction; returns the error, if any, and never keeps the result. */
  async function ownerTx(fn: (c: pg.Client) => Promise<void>): Promise<Error | undefined> {
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    try {
      await c.query('begin');
      await fn(c);
      await c.query('set constraints all immediate');
      return undefined;
    } catch (e) {
      return e as Error;
    } finally {
      await c.query('rollback').catch(() => undefined);
      await c.end();
    }
  }
  const markClosing = (c: pg.Client) => c.query(`update fiscal_year_closings set reopened_at = now(), reopened_by_user_id = $2, reopen_reason = 'test' where administration_id = $1`, [T.administrationId, T.userId]);
  const releaseLock = (c: pg.Client) => c.query(`update period_locks set released_at = now(), released_by_user_id = $2 where administration_id = $1 and kind = 'full'`, [T.administrationId, T.userId]);
  const reverse = async (c: pg.Client, factor = -1, date = '2024-12-31') => {
    const e = await c.query<{ id: string }>(
      `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, fiscal_year_closing_id, reverses_entry_id, created_via)
       select administration_id, 990100, $2, $2, 'raw', source_type, fiscal_year_closing_id, id, 'system' from journal_entries
        where administration_id = $1 and source_type = 'year_close' returning id`,
      [T.administrationId, date],
    );
    await c.query(
      `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents)
       select l.administration_id, $2, l.line_no, l.ledger_account_id, l.amount_cents * $3::int from journal_lines l
         join journal_entries o on o.administration_id = l.administration_id and o.id = l.entry_id
        where l.administration_id = $1 and o.source_type = 'year_close' and o.reverses_entry_id is null`,
      [T.administrationId, e.rows[0]!.id, factor],
    );
  };

  it('the app role cannot reopen anything', async () => {
    const attempts: [string, RegExp][] = [
      [`update period_locks set released_at = now(), released_by_user_id = 'x'`, /permission denied/],
      [`update fiscal_year_closings set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'x'`, /permission denied/],
      [`update vat_returns set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'x'`, /Only the owner role/],
      [`insert into period_locks (administration_id, kind, start_date, end_date, released_at, released_by_user_id) values (app.current_administration_id(), 'full', '2030-01-01', '2030-12-31', now(), 'x')`, /cannot be created as released/],
      [`insert into vat_returns (administration_id, period_start, period_end, rubrics, payable_cents, created_via, reopened_at, reopened_by_user_id, reopen_reason) values (app.current_administration_id(), '2030-01-01', '2030-03-31', '{}', 0, 'ui', now(), 'x', 'x')`, /cannot be created as reopened/],
      [`insert into fiscal_year_closings (administration_id, year, created_via, reopened_at, reopened_by_user_id, reopen_reason) values (app.current_administration_id(), 2030, 'ui', now(), 'x', 'x')`, /cannot be created as reopened/],
    ];
    for (const [q, message] of attempts) {
      const err = await inAppTransaction(appCtx(T), (c) => c.query(q).then(() => undefined));
      expect(err?.message, q).toMatch(message);
    }
    // The app's own reversal keeps refusing a closing entry.
    const [closing] = (await listFiscalYearClosings(T.ctx)).items;
    await expect(reverseJournalEntry(T.ctx, { entryId: closing!.journalEntryId!, date: '2025-01-01' })).rejects.toThrow(/afsluitboeking/);
  });

  it('the app role cannot reverse a closing entry, not as an ordinary entry either', async () => {
    const [closing] = (await listFiscalYearClosings(T.ctx)).items;
    for (const ref of [null, closing!.id]) {
      const err = await inAppTransaction(appCtx(T), (c) =>
        c
          .query(
            `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, fiscal_year_closing_id, reverses_entry_id, created_via)
             values ($1, 990300, '2025-01-05', '2025-01-05', 'raw', $2, $3, $4, 'system')`,
            [T.administrationId, ref ? 'year_close' : 'manual', ref, closing!.journalEntryId],
          )
          .then(() => undefined),
      );
      expect(err?.message).toMatch(ref ? /only be made in the transaction/ : /only be reversed by reopening/);
    }
  });

  it('a VAT quarter: the same rules with raw SQL, and nothing inside a savepoint', async () => {
    const V = await bookedYear('Bewaking btw BV');
    await closeQuarters(V, 2024, [1, 2]);
    const adm = V.administrationId;
    const mark = (c: pg.Client, start: string) => c.query(`update vat_returns set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'x' where administration_id = $1 and period_start = $2`, [adm, start]);
    expect((await ownerTx(async (c) => { await mark(c, '2024-01-01'); }))?.message).toMatch(/later quarter or its year is closed/);
    expect((await ownerTx(async (c) => { await mark(c, '2024-04-01'); }))?.message).toMatch(/release of its lock/);
    await reopen(V, { kind: 'quarter', year: 2024, quarter: 2 }, { notFiled: true });
    const release = (c: pg.Client) => c.query(`update period_locks set released_at = now(), released_by_user_id = 'x' where administration_id = $1 and start_date = '2024-01-01'`, [adm]);
    expect((await ownerTx(async (c) => { await mark(c, '2024-01-01'); await release(c); }))?.message).toMatch(/exact reversal/);
    await expect(
      withOwner((db) => db.transaction((tx) => tx.transaction((sp) => reopenInTransaction(sp, { administrationId: adm, email: emailOf(V), reason: 'x', target: { kind: 'quarter', year: 2024, quarter: 1 }, notFiled: true })))),
    ).rejects.toMatchObject({ cause: { message: expect.stringMatching(/only be made in the transaction/) } });
    expect((await getVatQuarter(V.ctx, { year: 2024, quarter: 1 })).closed).toBe(true);
  });

  it('an earlier year stays closed while a later one is, also with raw SQL', async () => {
    const Y = await createTenant('Bewaking jaren BV');
    for (const y of [2023, 2024]) {
      await closeQuarters(Y, y);
      await closeFiscalYear(Y.ctx, { year: y });
    }
    await expect(asOwner(`update fiscal_year_closings set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'x' where administration_id = $1 and year = 2023`, [Y.administrationId])).rejects.toThrow(/while a later year is closed/);
  });

  it('a complete reopening passes; a part of it does not', async () => {
    expect(await ownerTx(async (c) => { await markClosing(c); await releaseLock(c); await reverse(c); })).toBeUndefined();
    expect((await ownerTx(async (c) => { await markClosing(c); }))?.message).toMatch(/release of its lock/);
    expect((await ownerTx(async (c) => { await releaseLock(c); }))?.message).toMatch(/together with its closing/);
    expect((await ownerTx(async (c) => { await markClosing(c); await releaseLock(c); }))?.message).toMatch(/exact reversal/);
    // Without reopening there is no reversal, and a reversal must be the exact opposite on the same date.
    expect((await ownerTx((c) => reverse(c)))?.message).toMatch(/only be made in the transaction of its fiscal year closing/);
    expect((await ownerTx(async (c) => { await markClosing(c); await releaseLock(c); await reverse(c, -2); }))?.message).toMatch(/exact reversal/);
    expect((await ownerTx(async (c) => { await markClosing(c); await releaseLock(c); await reverse(c, -1, '2024-12-30'); }))?.message).toMatch(/exact reversal/);
  });

  it('nothing else about a closing or lock can change, and rows are never deleted', async () => {
    const adm = [T.administrationId];
    expect((await ownerTx((c) => c.query(`update period_locks set end_date = '2024-12-30' where administration_id = $1 and kind = 'full'`, adm).then(() => undefined)))?.message).toMatch(/not allowed/);
    expect((await ownerTx((c) => c.query(`update fiscal_year_closings set year = 2022 where administration_id = $1`, adm).then(() => undefined)))?.message).toMatch(/not allowed/);
    for (const t of ['period_locks', 'fiscal_year_closings', 'vat_returns']) {
      expect((await ownerTx((c) => c.query(`delete from ${t} where administration_id = $1`, adm).then(() => undefined)))?.message, t).toMatch(/not allowed/);
    }
    expect((await ownerTx(async (c) => { await markClosing(c); await c.query(`update fiscal_year_closings set reopen_reason = 'anders' where administration_id = $1`, adm); }))?.message).toMatch(/not allowed/);
  });

  it('no booking runs while a period is being reopened', async () => {
    const stop = new Error('stop');
    await withOwner((db) =>
      db.transaction(async (tx) => {
        await reopenInTransaction(tx, { administrationId: T.administrationId, email: emailOf(T), reason: 'test', target: { kind: 'year', year: 2024 } });
        const err = await inAppTransaction(appCtx(T), async (c) => {
          await c.query(`set local lock_timeout = '300ms'`);
          await c.query(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 990200, '2024-07-01', '2024-07-01', 'raw', 'manual', 'system')`, [T.administrationId]);
        });
        expect(err?.message).toMatch(/lock timeout/);
        throw stop;
      }),
    ).catch((e: unknown) => {
      if (e !== stop) throw e;
    });
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).yearClosed).not.toBeNull();
  });
});

describe('the reopen script', () => {
  let T: Tenant;
  let work: string;
  const root = path.resolve(import.meta.dirname, '../..');

  async function script(...args: string[]): Promise<{ code: number; out: string }> {
    const run = promisify(execFile);
    try {
      const r = await run(path.join(root, 'node_modules/.bin/tsx'), ['scripts/reopen.ts', ...args], { cwd: root, env: { ...process.env, DATABASE_OWNER_URL: ownerUrl(), BACKUP_DIR: work } });
      return { code: 0, out: r.stdout + r.stderr };
    } catch (e) {
      const x = e as { code: number; stdout: string; stderr: string };
      return { code: x.code, out: x.stdout + x.stderr };
    }
  }

  /** A minimal valid backup folder made at `at`. */
  async function fakeBackup(at: Date): Promise<void> {
    const dir = path.join(work, `daelder-${at.toISOString().slice(0, 19).replace(/:/g, '-')}Z`);
    await mkdir(dir, { recursive: true });
    const dump = Buffer.from('dump');
    await writeFile(path.join(dir, 'database.dump'), dump);
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ version: MANIFEST_VERSION, createdAt: at.toISOString(), database: { file: 'database.dump', sha256: sha256(dump), bytes: dump.byteLength }, documents: [] }));
  }

  beforeAll(async () => {
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-reopen-'));
    T = await bookedYear('Script BV');
    await closeQuarters(T, 2024);
    await closeFiscalYear(T.ctx, { year: 2024 });
  });
  afterAll(() => rm(work, { recursive: true, force: true }));

  it('a backup of at most an hour old is required', async () => {
    const now = new Date('2026-12-23T12:00:00Z');
    await expect(requireRecentBackup(work, 3_600_000, now)).rejects.toThrow(/backup/);
    await fakeBackup(new Date('2026-12-23T10:59:00Z'));
    await expect(requireRecentBackup(work, 3_600_000, now)).rejects.toThrow(/backup/);
    await fakeBackup(new Date('2026-12-23T11:30:00Z'));
    await expect(requireRecentBackup(work, 3_600_000, now)).resolves.toMatch(/11-30-00Z$/);
    await fakeBackup(new Date('2026-12-23T12:30:00Z'));
    await expect(requireRecentBackup(work, 3_600_000, now)).rejects.toThrow(/backup/);
    await expect(requireRecentBackup(path.join(work, 'bestaat-niet'), 3_600_000, now)).rejects.toThrow(/backup/);
  });

  it('shows, refuses without a recent backup, and reopens with one', async () => {
    const args = ['--administration', T.administrationId, '--year', '2024', '--email', emailOf(T), '--reason', 'Bankbestand vergeten'];
    const show = await script(...args);
    expect(show).toMatchObject({ code: 0, out: expect.stringMatching(/Er is niets gewijzigd/) });
    expect(show.out).toMatch(/8000 .*0,00.*-1\.000,99/);
    await rm(work, { recursive: true, force: true });
    await mkdir(work);
    expect(await script(...args, '--confirm')).toMatchObject({ code: 1, out: expect.stringMatching(/backup/) });
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).yearClosed).not.toBeNull();
    await fakeBackup(new Date());
    expect(await script(...args, '--confirm')).toMatchObject({ code: 0, out: expect.stringMatching(/Boekjaar 2024 is heropend/) });
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).yearClosed).toBeNull();
  });

  it('a supplement: shows its corrections and the balances, and reopens it (B255)', async () => {
    const S = await createTenant('Script suppletie BV');
    await closeVatQuarter(S.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const code = await vatCodeId(S.administrationId, 'V21');
    const line = async (account: string, amountCents: number, vatCodeId?: string) => ({ ledgerAccountId: await accountId(S.administrationId, account), amountCents, vatCodeId });
    const d = await createManualEntryDraft(S.ctx, { date: '2026-05-01', description: 'Vergeten factuur', correctsQuarter: { year: 2026, quarter: 1 }, lines: [await line('1000', 605000), await line('8000', -500000, code), await line('1500', -105000, code)] });
    await postManualEntry(S.ctx, { id: d.id });
    await closeVatSupplement(S.ctx, { year: 2026, quarter: 1 });
    const args = ['--administration', S.administrationId, '--supplement', '2026-Q1', '--email', emailOf(S), '--reason', 'Factuur bestaat niet'];
    const show = await script(...args);
    expect(show).toMatchObject({ code: 0, out: expect.stringMatching(/Suppletie 1 over Q1 2026, afgesloten op .*Er is niets gewijzigd/s) });
    expect(show.out).toMatch(/01-05-2026 {2}boeking \d+ {2}1\.050,00 {2}Vergeten factuur/);
    await fakeBackup(new Date());
    expect(await script(...args, '--not-filed', '--confirm')).toMatchObject({ code: 0, out: expect.stringMatching(/Suppletie 1 over Q1 2026 is heropend/) });
    expect(await getVatQuarter(S.ctx, { year: 2026, quarter: 1 })).toMatchObject({ supplements: [], openCorrections: { netVatCents: 105000 } });
  });

  it('refuses wrong arguments', async () => {
    expect((await script('--year', '2024')).code).toBe(64);
    // Without an administration it lists the ones this user owns, and no others.
    const list = await script('--year', '2024', '--email', emailOf(T), '--reason', 'x');
    expect(list).toMatchObject({ code: 64, out: expect.stringContaining(T.administrationId) });
    expect(list.out.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g)).toEqual([T.administrationId]);
    expect((await script('--administration', T.administrationId, '--year', '2024', '--quarter', '2024-Q1', '--email', 'x', '--reason', 'x')).code).toBe(64);
    expect((await script('--administration', T.administrationId, '--quarter', '2024-5', '--email', 'x', '--reason', 'x')).code).toBe(64);
    for (const more of [['--quarter', '2024-Q1', '--supplement', '2024-Q1'], ['--supplement', '2024'], []]) {
      expect((await script('--administration', T.administrationId, ...more, '--email', 'x', '--reason', 'x')).code, more.join(' ')).toBe(64);
    }
  });
});
