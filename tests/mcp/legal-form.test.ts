import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHARED_CHART } from '../../src/core/ledger-chart';
import { type LegalFormProfile, chartOf, legalFormProfile } from '../../src/core/legal-form-profiles';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { withAdministration } from '../../src/db/tenant';
import { completeOnboarding, updateAdministration } from '../../src/services/administration';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { NOT_SET_UP, ServiceError } from '../../src/services/context';
import { postJournalEntry } from '../../src/services/journal';
import { createLedgerAccount, deleteLedgerAccount, listLedgerAccounts, updateLedgerAccount } from '../../src/services/ledger-accounts';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { bookPurchaseDocument, registerPrivatePayment, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { applyLegalForm } from '../../src/services/legal-form';
import { reopenPeriod } from '../../src/services/reopen';
import { getBalanceSheet } from '../../src/services/reports';
import { finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, createUser, inAppTransaction, ownerUrl, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { importAuditfile } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, draft, dutchCustomer } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md fase 9: the equity accounts come with the legal form, nothing can be booked before that (UI
// services, MCP and database), and the property closes_at_year_end decides what a year closing brings to 0.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const SOLE = legalFormProfile('sole_proprietorship');
/** An invented legal form, only here: capital that stays, and another account for the result. */
const OTHER: LegalFormProfile = {
  ...SOLE,
  equityAccounts: [
    { code: '0500', name: 'Aandelenkapitaal', type: 'equity', systemRole: null, defaultVatCode: null, closesAtYearEnd: false },
    { code: '0510', name: 'Overige reserves', type: 'equity', systemRole: 'equity', defaultVatCode: null, closesAtYearEnd: false },
  ],
  ownEquityClosesAtYearEnd: false,
};
let server: Awaited<ReturnType<typeof startAppServer>>;

/** An administration as scripts/create-user.ts makes it: without a legal form and without equity accounts. */
async function newInstallation(name: string): Promise<Tenant> {
  const userId = await createUser(name);
  const { db, close } = ownerDb(ownerUrl());
  try {
    const administrationId = await db.transaction((tx) => createAdministration(tx, { name, ownerUserId: userId, legalForm: null }));
    return { userId, administrationId, ctx: { userId, administrationId, source: 'ui', requestId: randomUUID() } };
  } finally {
    await close();
  }
}

async function connect(t: Tenant): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope: 'read write' });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

const accounts = async (t: Tenant) =>
  (await asOwner<{ code: string; name: string; type: string; role: string | null; closes: boolean; archived: boolean }>(
    `select code, name, type, system_role as role, closes_at_year_end as closes, archived_at is not null as archived from ledger_accounts where administration_id = $1 order by code`, [t.administrationId])).rows;
const chart = (codes: readonly { code: string; name: string; type: string; systemRole: string | null; closesAtYearEnd: boolean }[]) =>
  codes.map((a) => ({ code: a.code, name: a.name, type: a.type, role: a.systemRole, closes: a.closesAtYearEnd, archived: false }));
const booked = async (t: Tenant) =>
  (await asOwner<{ n: number; next: number }>(`select (select count(*)::int from journal_entries where administration_id = $1) as n, coalesce((select sum(next_value)::int from number_sequences where administration_id = $1), 0) as next`, [t.administrationId])).rows[0]!;
const app = (t: Tenant) => ({ userId: t.userId, administrationId: t.administrationId });
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

describe('a new administration', () => {
  let T: Tenant;
  let bankTx: string;
  let invoice: string;
  let purchase: string;
  let manual: string;

  beforeAll(async () => {
    T = await newInstallation('Nieuw');
    await completeSeller(T.ctx);
    invoice = (await draft(T.ctx, (await dutchCustomer(T.ctx)).id)).id;
    const imp = await importBankFile(T.ctx, { filename: 'bank.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-03-05', amountCents: -5000, name: 'Eigen rekening', iban: 'NL02XBNK0000000003', description: 'Opname' }]) });
    bankTx = (await listBankTransactions(T.ctx, { bankAccountId: imp.bankAccountId, status: 'all' })).items[0]!.id;
    extractorAnswers(answer());
    purchase = (await uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: pdfBytes() })).id;
    await updatePurchaseDocumentDraft(T.ctx, {
      id: purchase,
      newSupplier: { companyName: 'Leverancier BV', countryCode: 'NL' },
      invoiceDate: '2026-03-05',
      lines: [{ ledgerAccountId: await accountId(T.administrationId, '4200'), vatCodeId: await vatCodeId(T.administrationId, 'I21'), amountCents: 5000 }],
    });
    manual = (await createManualEntryDraft(T.ctx, { date: '2026-03-01', description: 'Memoriaal', lines: [
      { ledgerAccountId: await accountId(T.administrationId, '4930'), amountCents: 100 },
      { ledgerAccountId: await accountId(T.administrationId, '4900'), amountCents: -100 },
    ] })).id;
  });

  it('has the shared part of the chart only', async () => {
    const rows = await accounts(T);
    expect(rows.some((a) => a.type === 'equity')).toBe(false);
    expect(rows).toEqual(chart(SHARED_CHART))
  });

  it('refuses every kind of booking in the services, and takes no number for it', async () => {
    const before = await booked(T);
    const lines = [{ ledgerAccountId: await accountId(T.administrationId, '4930'), amountCents: 100 }, { ledgerAccountId: await accountId(T.administrationId, '4900'), amountCents: -100 }];
    const attempts: [string, () => Promise<unknown>][] = [
      ['sales', () => finalizeSalesInvoice(T.ctx, { id: invoice })],
      ['purchase', () => bookPurchaseDocument(T.ctx, { id: purchase })],
      ['bank direct', async () => bookBankTransaction(T.ctx, { id: bankTx, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '4930') } })],
      ['bank private', () => bookBankTransaction(T.ctx, { id: bankTx, booking: { type: 'private' } })],
      ['manual', () => postManualEntry(T.ctx, { id: manual })],
      ['journal', () => postJournalEntry(T.ctx, { date: '2026-03-01', description: 'x', lines })],
    ];
    for (const [name, attempt] of attempts) await expect(attempt(), name).rejects.toMatchObject({ code: 'validation', message: NOT_SET_UP });
    await expect(importAuditfile(T.ctx, miniXaf({ txs: [{ date: '2025-02-01', lines: [['4000', 100], ['1600', -100]] }] }))).rejects.toMatchObject({ code: 'validation', message: NOT_SET_UP });
    expect(await booked(T)).toEqual(before);
    expect(before.n).toBe(0);
  });

  it('refuses it via the MCP client too, and says what to do', async () => {
    const client = await connect(T);
    for (const [name, args] of [
      ['book_purchase_document', { id: purchase }],
      ['book_bank_transaction', { id: bankTx, booking: { type: 'private' } }],
    ] as const) {
      const res = await client.callTool({ name, arguments: { ...args, idempotency_key: randomUUID() } });
      expect(res.isError, name).toBe(true);
      expect(JSON.stringify(res.content), name).toContain('nog niet ingericht');
    }
    expect((await booked(T)).n).toBe(0);
    await client.close();
  });

  it('refuses it in the database', async () => {
    const e = await inAppTransaction(app(T), async (c) => {
      await c.query(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 1, '2026-03-01', '2026-03-01', 'raw', 'manual', 'system')`, [T.administrationId]);
    });
    expect(e?.message).toMatch(/is not set up/);
  });

  it('gets the equity accounts with the legal form, and can book after that', async () => {
    await expect(completeOnboarding(T.ctx, { legalForm: 'foundation_or_association' } as never)).rejects.toSatisfy((e) => code(e) === 'validation');
    expect((await accounts(T)).some((a) => a.type === 'equity')).toBe(false);
    // Two tabs at once: one wins, and the accounts are there once.
    const both = await Promise.allSettled([1, 2].map(() => completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' })));
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(code((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toBe('conflict');
    expect((await accounts(T))).toEqual(chart(chartOf(SOLE)));

    await finalizeSalesInvoice(T.ctx, { id: invoice });
    await bookPurchaseDocument(T.ctx, { id: purchase });
    await registerPrivatePayment(T.ctx, { id: purchase });
    await bookBankTransaction(T.ctx, { id: bankTx, booking: { type: 'private' } });
    await postManualEntry(T.ctx, { id: manual });
    const sheet = await getBalanceSheet(T.ctx, { date: '2026-12-31' });
    expect(sheet.balanced).toBe(true);
    expect(sheet.equity.map((a) => [a.code, a.amountCents])).toEqual(expect.arrayContaining([['0510', 6050], ['0520', -5000]]));
  });

  it('keeps its legal form after that, in the service and in the database', async () => {
    await expect(completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' })).rejects.toSatisfy((e) => code(e) === 'conflict');
    await expect(updateAdministration(T.ctx, { legalForm: 'sole_proprietorship' } as never)).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(asOwner(`update administrations set legal_form = 'private_limited' where id = $1`, [T.administrationId])).rejects.toThrow(/legal form of administration .* is fixed/);
    await expect(asOwner(`update administrations set onboarded_at = null where id = $1`, [T.administrationId])).rejects.toThrow(/cannot be undone/);
  });
});

describe('an administration from before this version', () => {
  it('that skipped the setup keeps booking, and the setup then changes no account', async () => {
    const T = await createTenant('Bestaand');
    await createLedgerAccount(T.ctx, { code: '0540', name: 'Eigen reserve', type: 'equity' });
    const before = await accounts(T);
    expect(before.find((a) => a.code === '0540')?.closes).toBe(true);
    await postJournalEntry(T.ctx, { date: '2026-02-01', description: 'Storting', lines: [{ ledgerAccountId: await accountId(T.administrationId, '1000'), amountCents: 900 }, { ledgerAccountId: await accountId(T.administrationId, '0540'), amountCents: -900 }] });
    // With a booking the legal form is fixed, also before the setup is done.
    await expect(asOwner(`update administrations set legal_form = 'private_limited' where id = $1`, [T.administrationId])).rejects.toThrow(/is fixed/);
    await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' });
    expect(await accounts(T)).toEqual(before);
  });

  it('only gets what is missing, and only when nothing is booked', async () => {
    for (const withBooking of [false, true]) {
      const T = await createTenant('Verwijderd');
      const all = await accounts(T);
      await deleteLedgerAccount(T.ctx, { id: await accountId(T.administrationId, '0530') });
      if (withBooking) await postJournalEntry(T.ctx, { date: '2026-02-01', description: 'x', lines: [{ ledgerAccountId: await accountId(T.administrationId, '1000'), amountCents: 5 }, { ledgerAccountId: await accountId(T.administrationId, '0510'), amountCents: -5 }] });
      await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' });
      expect(await accounts(T)).toEqual(withBooking ? all.filter((a) => a.code !== '0530') : all);
    }
  });

  it('gets the setup for another legal form: the unused equity part is archived, but not once something is booked', async () => {
    const T = await createTenant('Andere rechtsvorm');
    await createLedgerAccount(T.ctx, { code: '0540', name: 'Eigen reserve', type: 'equity' });
    const apply = () => withAdministration(T.ctx, (tx) => applyLegalForm(tx, T.administrationId, OTHER, SOLE));
    expect(await apply()).toMatchObject({ archived: ['0500', '0510', '0520', '0530'], added: [{ code: '0501' }, { code: '0511' }] });
    expect((await accounts(T)).filter((a) => a.type === 'equity').map((a) => [a.code, a.role, a.closes, a.archived])).toEqual([
      ['0500', null, false, true], ['0501', null, false, false], ['0510', null, true, true], ['0511', 'equity', false, false],
      ['0520', null, true, true], ['0530', null, true, true], ['0540', null, false, false],
    ]);

    const B = await createTenant('Al geboekt');
    await postJournalEntry(B.ctx, { date: '2026-02-01', description: 'x', lines: [{ ledgerAccountId: await accountId(B.administrationId, '1000'), amountCents: 5 }, { ledgerAccountId: await accountId(B.administrationId, '4930'), amountCents: -5 }] });
    await expect(asOwner(`update ledger_accounts set system_role = null, archived_at = now() where administration_id = $1 and code = '0510'`, [B.administrationId])).rejects.toThrow(/cannot change/);
  });

  it('the setup waits for a booking that is under way, and then sees it', async () => {
    const T = await createTenant('Tegelijk');
    const [a, b] = [await accountId(T.administrationId, '4930'), await accountId(T.administrationId, '4900')];
    await deleteLedgerAccount(T.ctx, { id: await accountId(T.administrationId, '0530') });
    let done = false;
    let setup: Promise<unknown> | undefined;
    const error = await inAppTransaction(app(T), async (c) => {
      const e = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 1, '2026-03-01', '2026-03-01', 'raw', 'manual', 'system') returning id`, [T.administrationId]);
      await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, 100), ($1, $2, 2, $4, -100)`, [T.administrationId, e.rows[0]!.id, a, b]);
      setup = completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' }).finally(() => (done = true));
      await new Promise((r) => setTimeout(r, 400));
      expect(done).toBe(false);
    });
    expect(error).toBeUndefined();
    await setup;
    // It saw the booking: with one, a deleted account is not added again.
    expect((await accounts(T)).some((x) => x.code === '0530')).toBe(false);
  });

  it('keeps an own account with a standard code; that one gets the next free code, also in the suggestion of an import', async () => {
    const T = await newInstallation('Eigen code');
    await createLedgerAccount(T.ctx, { code: '0510', name: 'Mijn kapitaal', type: 'equity' });
    await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' });
    const equity = (await accounts(T)).filter((a) => a.type === 'equity').map((a) => [a.code, a.name, a.role]);
    expect(equity).toEqual([
      ['0500', 'Eigen vermogen', 'equity'], ['0510', 'Mijn kapitaal', null], ['0511', 'Privéstortingen', 'private_deposits'],
      ['0520', 'Privé-opnamen', 'private_withdrawals'], ['0530', 'Privé: inkomstenbelasting en Zvw', null],
    ]);
  });

  it('gives up a system role only together with archiving, before the setup and without bookings', async () => {
    const T = await createTenant('Rollen');
    const set = (sql: string) => asOwner(`update ledger_accounts set ${sql} where administration_id = $1 and code = '0510'`, [T.administrationId]);
    await expect(set('system_role = null')).rejects.toThrow(/cannot change/);
    await expect(set(`system_role = null, type = 'asset', closes_at_year_end = false, archived_at = now()`)).rejects.toThrow(/cannot change/);
    await expect(asOwner(`update ledger_accounts set system_role = null, archived_at = now() where administration_id = $1 and code = '1100'`, [T.administrationId])).rejects.toThrow(/cannot change/);
    await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' });
    await expect(set('system_role = null, archived_at = now()')).rejects.toThrow(/cannot change/);
  });
});

describe('a new administration, from the setup to a closed year', () => {
  it('books, closes, reopens and closes again', async () => {
    const T = await newInstallation('Hele jaar');
    await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' });
    const id = async (c: string) => accountId(T.administrationId, c);
    const post = async (from: string, to: string, amountCents: number) => postJournalEntry(T.ctx, { date: '2024-03-01', description: 'x', lines: [{ ledgerAccountId: await id(from), amountCents }, { ledgerAccountId: await id(to), amountCents: -amountCents }] });
    await post('1000', '8000', 5000);
    await post('0520', '1000', 1200);
    await post('1000', '0510', 300);
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(T.ctx, { year: 2024, quarter });
    const first = await closeFiscalYear(T.ctx, { year: 2024 });
    expect(first).toMatchObject({ resultCents: 5000, privateCents: 900 });
    const sheet = await getBalanceSheet(T.ctx, { date: '2024-12-31' });
    expect(sheet.balances).toMatchObject({ '1000': 4100, '0500': -4100 });
    const { db, close } = ownerDb(ownerUrl());
    try {
      await reopenPeriod(db, { administrationId: T.administrationId, email: `${T.userId}@example.test`, reason: 'Test', target: { kind: 'year', year: 2024 } }, { confirm: true });
    } finally {
      await close();
    }
    expect(await closeFiscalYear(T.ctx, { year: 2024 })).toMatchObject({ resultCents: 5000, privateCents: 900 });
    expect(await getBalanceSheet(T.ctx, { date: '2024-12-31' })).toEqual(sheet);
  });

  it('imports an auditfile, with the equity on the account of the legal form and not on an own account with its code', async () => {
    const T = await newInstallation('Import');
    await createLedgerAccount(T.ctx, { code: '0500', name: 'Mijn machine', type: 'asset' });
    await completeOnboarding(T.ctx, { legalForm: 'sole_proprietorship' });
    await importAuditfile(T.ctx, miniXaf({ opening: [['1600', 900], ['0500', -900]], txs: [{ date: '2025-02-01', lines: [['4000', 100], ['0500', -100]] }] }));
    const sheet = await getBalanceSheet(T.ctx, { date: '2025-12-31' });
    expect(sheet.balances['0501']).toBe(-1000);
    expect(sheet.balances['0500'] ?? 0).toBe(0);
  });
});

describe('closes_at_year_end', () => {
  let T: Tenant;
  const id: Record<string, string> = {};
  const post = (date: string, lines: [string, number][]) => postJournalEntry(T.ctx, { date, description: 'x', lines: lines.map(([c, amountCents]) => ({ ledgerAccountId: id[c]!, amountCents })) });

  beforeAll(async () => {
    T = await createTenant('Kapitaal');
    await createLedgerAccount(T.ctx, { code: '0540', name: 'Eigen privé', type: 'equity' });
    // No legal form of today makes such an account, so the owner role does.
    await asOwner(`insert into ledger_accounts (administration_id, code, name, type, closes_at_year_end) values ($1, '0550', 'Blijvend kapitaal', 'equity', false)`, [T.administrationId]);
    for (const c of ['0500', '0520', '0540', '0550', '1000', '4930', '8000']) id[c] = await accountId(T.administrationId, c);
    await post('2024-02-01', [['1000', 10000], ['0550', -10000]]);
    await post('2024-03-01', [['1000', 700], ['0540', -700]]);
    await post('2024-04-01', [['0520', 300], ['1000', -300]]);
    await post('2024-05-01', [['4930', 200], ['1000', -200]]);
    for (const quarter of [1, 2, 3, 4]) await closeVatQuarter(T.ctx, { year: 2024, quarter });
  });

  it('is tied to the type and the role', async () => {
    for (const [type, closes, role] of [['asset', true, null], ['liability', true, null], ['revenue', false, null], ['expense', false, null]] as const) {
      await expect(asOwner(`insert into ledger_accounts (administration_id, code, name, type, system_role, closes_at_year_end) values ($1, '0999', 'x', $2, $3, $4)`, [T.administrationId, type, role, closes]), type).rejects.toThrow(/closes_at_year_end_check/);
    }
    await expect(asOwner(`update ledger_accounts set closes_at_year_end = true where administration_id = $1 and code = '0500'`, [T.administrationId])).rejects.toThrow(/closes at year end|closes_at_year_end/);
  });

  it('the role of the result account and the private accounts are for equity accounts only', async () => {
    const N = await newInstallation('Rol op activa');
    for (const role of ['equity', 'private_deposits', 'private_withdrawals']) {
      const e = await inAppTransaction(app(N), async (c) => void (await c.query(`insert into ledger_accounts (administration_id, code, name, type, system_role, closes_at_year_end) values ($1, '0999', 'x', 'asset', $2, false)`, [N.administrationId, role])));
      expect(e?.message, role).toMatch(/equity_role_check/);
    }
  });

  it('is fixed once the account has journal lines, and on a system account; not before', async () => {
    for (const c of ['0540', '0550', '0510']) {
      const e = await inAppTransaction(app(T), async (q) => void (await q.query(`update ledger_accounts set closes_at_year_end = not closes_at_year_end where administration_id = $1 and code = $2`, [T.administrationId, c])));
      expect(e?.message, c).toMatch(/closes at year end cannot change/);
    }
    const free = await createLedgerAccount(T.ctx, { code: '0560', name: 'Vrij', type: 'equity' });
    expect(await inAppTransaction(app(T), async (q) => void (await q.query(`update ledger_accounts set closes_at_year_end = false where id = $1`, [free.id])))).toBeUndefined();
    await updateLedgerAccount(T.ctx, { id: free.id, name: 'Nog steeds vrij' });
  });

  /** The closing entry of 2024 as raw SQL, in one transaction with its lock and closing row. */
  const rawClosing = (lines: [string, number][]) =>
    inAppTransaction(app(T), async (c) => {
      const closing = await c.query<{ id: string }>(`insert into fiscal_year_closings (administration_id, year, closed_by_user_id, created_via) values ($1, 2024, $2, 'ui') returning id`, [T.administrationId, T.userId]);
      const e = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via, fiscal_year_closing_id) values ($1, 999, '2024-12-31', '2024-12-31', 'raw', 'year_close', 'system', $2) returning id`, [T.administrationId, closing.rows[0]!.id]);
      for (const [i, [a, amount]] of lines.entries()) await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, $3, $4, $5)`, [T.administrationId, e.rows[0]!.id, i + 1, id[a], amount]);
      await c.query(`insert into period_locks (administration_id, kind, start_date, end_date, closed_by_user_id) values ($1, 'full', '2024-01-01', '2024-12-31', $2)`, [T.administrationId, T.userId]);
    });

  it('the database refuses a closing entry that empties equity that stays, or that leaves out what closes', async () => {
    const right: [string, number][] = [['0540', 700], ['0520', -300], ['4930', -200], ['0500', -200]];
    expect((await rawClosing([...right.slice(0, 3), ['0550', 10000], ['0500', -10200]]))?.message).toMatch(/may only have lines on/);
    expect((await rawClosing([['0520', -300], ['4930', -200], ['0500', 500]]))?.message).toMatch(/are not 0 on 31-12/);
    expect((await asOwner(`select 1 from fiscal_year_closings where administration_id = $1`, [T.administrationId])).rows).toHaveLength(0);
  });

  it('the service closes the year and the balance of that account stays', async () => {
    await closeFiscalYear(T.ctx, { year: 2024 });
    const sheet = await getBalanceSheet(T.ctx, { date: '2024-12-31' });
    const cents = Object.fromEntries(sheet.equity.map((a) => [a.code, a.amountCents]));
    expect(cents['0550']).toBe(10000);
    expect(cents['0500']).toBe(200); // 700 deposited - 300 taken out - 200 costs
    for (const c of ['0520', '0540']) expect(cents[c] ?? 0).toBe(0);
    expect(sheet).toMatchObject({ balanced: true, resultCents: 0, assetsCents: 10200 });
  });
});

describe('the words of the legal form', () => {
  it('are in the descriptions of the MCP tools', async () => {
    const T = await createTenant('Woorden');
    const client = await connect(T);
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    expect(tools.get('register_private_payment')).toMatchObject({ title: SOLE.words.privatePaid, description: SOLE.words.mcp.privatePayment });
    expect(JSON.stringify(tools.get('book_bank_transaction')!.inputSchema)).toContain(SOLE.words.mcp.privateBooking);
    expect(tools.get('get_balance_sheet')!.description).toContain(SOLE.words.equityInline);
    await client.close();
  });

  it('the setup is not an MCP tool, and the chart lists the same fields as before', async () => {
    const T = await createTenant('Velden');
    expect(Object.keys((await listLedgerAccounts(T.ctx)).items[0]!)).not.toContain('closesAtYearEnd');
    const client = await connect(T);
    expect((await client.listTools()).tools.map((t) => t.name).filter((n) => /onboard|legal/.test(n))).toEqual([]);
    await client.close();
  });
});
