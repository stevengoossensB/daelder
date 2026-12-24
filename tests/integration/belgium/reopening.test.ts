import '../../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../../src/db/admin';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { closeVatPeriod, getVatPeriod, listVatPeriodReturns, setVatPeriodFiledOn } from '../../../src/services/belgium/closing';
import { closeFiscalYear, listFiscalYearClosings } from '../../../src/services/closing';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { type ReopenInput, reopenPeriod } from '../../../src/services/reopen';
import { getBelgianVatReport } from '../../../src/services/belgium/reports';
import { getBalanceSheet, getPeriodStatus, getProfitAndLoss, getTrialBalance, getYearOverview } from '../../../src/services/reports';
import { ingCsv } from '../../helpers/bank';
import { accountId, asOwner, inAppTransaction, ownerUrl, vatCodeId } from '../../helpers/db';
import { finalInvoice } from '../../helpers/sales';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';

// docs/voorstel-heropenen.md: reopening a fiscal year or a VAT quarter as the owner role. Nothing in the
// ledger is changed or removed: the closing entry is reversed and the lock is marked as released.

type Tenant = Awaited<ReturnType<typeof createBelgianTenant>>;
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
  for (const quarter of quarters) await closeVatPeriod(t.ctx, { year, quarter });
}

/** An administration with a 2024 that has revenue, VAT, bank and private bookings; nothing closed yet. */
async function bookedYear(name: string): Promise<Tenant> {
  const t = await createBelgianTenant(name);
  await completeBelgianSeller(t.ctx);
  const customer = await belgianCustomer(t.ctx);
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
    vat: await getBelgianVatReport(t.ctx, period),
    balance: await getBalanceSheet(t.ctx, { date: '2024-12-31' }),
    nextYear: await getBalanceSheet(t.ctx, { date: '2025-01-01' }),
    trial: (await getTrialBalance(t.ctx, period)).items.map((a) => ({ code: a.code, closing: a.closingBalanceCents })),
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
    expect(r.accounts).toContainEqual(expect.objectContaining({ code: '700000', beforeCents: 0, afterCents: -100099 }));
    expect(r.accounts).toContainEqual(expect.objectContaining({ code: '100200', beforeCents: 0, afterCents: 5000 }));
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
    expect(await balance(T, '700000')).toBe(-100099);
    expect(await balance(T, '100200')).toBe(5000);
    expect(await balance(T, '100000')).toBe(0);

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
    expect(s.vatPeriods!.map((q) => [q.vatLocked, q.fullLocked])).toEqual(Array(4).fill([true, false]));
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
        { ledgerAccountId: await accountId(T.administrationId, '612000'), amountCents: 10000, vatCodeId: v21 },
        { ledgerAccountId: await accountId(T.administrationId, '411000'), amountCents: 2100, vatCodeId: v21 },
        { ledgerAccountId: await accountId(T.administrationId, '100100'), amountCents: -12100 },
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
    await bookBankTransaction(T.ctx, { id: tx!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '612000') } });
    const closed = await closeFiscalYear(T.ctx, { year: 2024 });
    const before = closedReports.pl.resultCents;
    expect(closed.resultCents).toBe(before - 1000);
    expect((await getProfitAndLoss(T.ctx, { year: 2024 })).resultCents).toBe(before - 1000);
    for (const code of ['700000', '612000', '100200']) expect(await balance(T, code), code).toBe(0);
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
    const T = await createBelgianTenant('Twee jaren BV');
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

  it('needs a reason, an owner of this administration, and refuses a full lock that is not a year closing', async () => {
    const T = await createBelgianTenant('Voorwaarden BV');
    const viewer = await createBelgianTenant('Kijker', 'viewer');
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
    const A = await createBelgianTenant('Heropen A');
    const B = await createBelgianTenant('Heropen B');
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
    const first = await getVatPeriod(T.ctx, { year: 2024, quarter: 1 });
    const report = await getBelgianVatReport(T.ctx, { year: 2024, quarter: 1 });
    const settled = await balance(T, '451200');
    await reopen(T, { kind: 'quarter', year: 2024, quarter: 2 }, { notFiled: true });
    await reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { notFiled: true });
    for (const [code, cents] of [['451000', -21021], ['451200', 0]] as const) expect(await balance(T, code), code).toBe(cents);

    const open = await getVatPeriod(T.ctx, { year: 2024, quarter: 1 });
    expect(open).toMatchObject({ closed: false, canClose: true, vatReturnId: null, payableCents: first.payableCents });
    expect(await getBelgianVatReport(T.ctx, { year: 2024, quarter: 1 })).toEqual(report);
    expect((await listVatPeriodReturns(T.ctx)).items).toEqual([]);
    // The filing date of the expired return cannot be set any more.
    await expect(setVatPeriodFiledOn(T.ctx, { vatReturnId: first.vatReturnId!, filedOn: '2024-04-20' })).rejects.toThrow(/niet gevonden/);

    // A second invoice in the quarter, then close again.
    await finalInvoice(T.ctx, (await belgianCustomer(T.ctx, { companyName: 'Tweede Klant BV' })).id, { invoiceDate: '2024-03-20', amountCents: 10000 });
    const again = await closeVatPeriod(T.ctx, { year: 2024, quarter: 1 });
    expect(again.vatReturnId).not.toBe(first.vatReturnId);
    expect(again.payableCents).toBe(23121);
    expect((await getVatPeriod(T.ctx, { year: 2024, quarter: 1 })).journalEntryId).toBe(again.journalEntryId);
    expect(await balance(T, '451000')).toBe(0);
    expect(await balance(T, '451200')).toBe(settled - 2100);
    const s = await getPeriodStatus(T.ctx, { year: 2024 });
    expect(s.vatPeriods![0]).toMatchObject({ vatLocked: true, vatReturn: { id: again.vatReturnId, payableCents: 23121 } });
    expect(s.reopenings.map((r) => [r.kind, r.quarter])).toEqual([['quarter', 2], ['quarter', 1]]);
  });

  it('shows the bookings on Btw-rekening after the quarter: a payment means the return was filed', async () => {
    const d = await createManualEntryDraft(T.ctx, {
      date: '2024-04-25',
      description: 'Betaling btw Q1',
      lines: [
        { ledgerAccountId: await accountId(T.administrationId, '451200'), amountCents: 23121 },
        { ledgerAccountId: await accountId(T.administrationId, '100100'), amountCents: -23121 },
      ],
    });
    await postManualEntry(T.ctx, { id: d.id });
    const r = await reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { confirm: false });
    expect(r.notes[0]).toMatch(/--not-filed/);
    expect(r.settlementEntries).toEqual([expect.objectContaining({ date: '2024-04-25', description: 'Betaling btw Q1', amountCents: 23121 })]);
  });

  it('refuses a filed return and names the two routes, and the database refuses it too', async () => {
    const { vatReturnId } = await getVatPeriod(T.ctx, { year: 2024, quarter: 1 });
    await setVatPeriodFiledOn(T.ctx, { vatReturnId: vatReturnId!, filedOn: '2024-04-20' });
    const e = await reopen(T, { kind: 'quarter', year: 2024, quarter: 1 }, { notFiled: true }).catch((x: Error) => x.message);
    expect(e).toMatch(/ingediend op 20-04-2024/);
    expect(e).toMatch(/volgende aangifte/);
    await expect(asOwner(`update vat_returns set reopened_at = now(), reopened_by_user_id = 'x', reopen_reason = 'x' where id = $1`, [vatReturnId])).rejects.toThrow(/filed VAT return cannot be reopened/);
  });

  it('refuses a quarter of a closed year: first the year', async () => {
    const U = await createBelgianTenant('Eerst het jaar BV');
    await closeQuarters(U, 2024);
    await closeFiscalYear(U.ctx, { year: 2024 });
    await expect(reopen(U, { kind: 'quarter', year: 2024, quarter: 4 }, { notFiled: true })).rejects.toThrow(/eerst boekjaar 2024/);
    await reopen(U, { kind: 'year', year: 2024 });
    await expect(reopen(U, { kind: 'quarter', year: 2024, quarter: 4 }, { notFiled: true })).resolves.toMatchObject({ confirmed: true, reversal: null });
    await expect(closeFiscalYear(U.ctx, { year: 2024 })).rejects.toThrow(/kwartaal 4 2024/);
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
    await finalInvoice(T.ctx, (await belgianCustomer(T.ctx, { companyName: 'Decemberklant BV' })).id, { invoiceDate: '2024-12-10', amountCents: 5555 });
    const q4 = await closeVatPeriod(T.ctx, { year: 2024, quarter: 4 });
    // 55,55 x 21% = 11,67 (rounded per invoice); the return is exact.
    expect(q4).toMatchObject({ payableCents: 1167 });
    const closed = await closeFiscalYear(T.ctx, { year: 2024 });
    expect(closed.resultCents).toBe(first.resultCents + 5555);
    for (const code of ['700000', '100200', '451000']) expect(await balance(T, code), code).toBe(0);
    expect(await balance(T, '100000')).toBe(-(closed.resultCents - 5000));
    const before = await reports(T);
    expect(before.balance).toMatchObject({ balanced: true, resultCents: 0 });
    await both();
    await closeVatPeriod(T.ctx, { year: 2024, quarter: 4 });
    await closeFiscalYear(T.ctx, { year: 2024 });
    expect(await reports(T)).toEqual(before);
  });
});
