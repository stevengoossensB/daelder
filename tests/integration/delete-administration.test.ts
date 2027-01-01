import '../helpers/storage';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { updateAdministration } from '../../src/services/administration';
import { mailInvoice, saveMailTemplate } from '../../src/services/invoice-mails';
import { mailToFolder } from '../helpers/mail';
import { type ErasableStorage, LocalStorage, S3Storage, getStorage, storageKey } from '../../src/lib/storage';
import { createBookingRule } from '../../src/services/bank';
import { closeFiscalYear } from '../../src/services/closing';
import { type Ctx } from '../../src/services/context';
import { deleteAdministration, listUnfinishedDeletions, previewDeletion } from '../../src/services/delete-administration';
import { attachEntryDocument } from '../../src/services/entry-documents';
import { requestExport } from '../../src/services/export';
import { inviteMember } from '../../src/services/members';
import { createProduct } from '../../src/services/products';
import { getBalanceSheet, getProfitAndLoss, getVatReport } from '../../src/services/reports';
import { BELGIAN_TABLES } from '../helpers/belgium';
import { accountId, appClient, asOwner, createTenant, createUser, inAppTransaction, ownerUrl, vatCodeId } from '../helpers/db';
import { startFakeS3 } from '../helpers/fake-s3';
import { startAppServer } from '../helpers/http-server';
import { importAuditfile } from '../helpers/ledger-import';
import { startWith, typedInvoice } from '../helpers/opening-balance';
import { addPerson, createSession, tokenOf } from '../helpers/members';
import { miniXaf } from '../helpers/mini-xaf';
import { TWO_PARTNERS, bookPartnershipYear, closeQuartersOf, createPartnership, partnerIds } from '../helpers/partnership';
import { pdfBytes } from '../helpers/purchases';
import { switchReadOnly } from '../helpers/read-only';
import { signAccessToken } from '../helpers/tokens';
import { addCorrection, keep, purchase } from '../helpers/vat-corrections';
import { callTool } from '../helpers/without-vat';
import two from '../fixtures/verwacht/vof-twee-vennoten.json';

// SPEC.md point 16, PLAN.md phase 16: a whole administration goes, for good, and nothing of another one changes.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(() => server?.close());

async function connect(ctx: Pick<Ctx, 'userId' | 'administrationId'>): Promise<Client> {
  const token = await signAccessToken({ userId: ctx.userId, administrationId: ctx.administrationId, scope: 'read write' });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

async function withOwner<T>(fn: (db: ReturnType<typeof ownerDb>['db']) => Promise<T>): Promise<T> {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await fn(db);
  } finally {
    await close();
  }
}
const remove = (id: string, storage: ErasableStorage = getStorage()) => withOwner((db) => deleteAdministration(db, storage, id, 10));

const tables = async (schema: string) => (await asOwner<{ t: string }>(`select tablename as t from pg_tables where schemaname = $1 order by 1`, [schema])).rows.map((r) => r.t);

/** Every table that still has this text anywhere in a row. */
async function mentions(text: string): Promise<string[]> {
  const found: string[] = [];
  for (const schema of ['public', 'auth']) {
    for (const t of await tables(schema)) if ((await asOwner(`select 1 from ${schema}.${t} x where strpos(x::text, $1) > 0 limit 1`, [text])).rowCount) found.push(`${schema}.${t}`);
  }
  return found;
}

/** Rows per table of one administration, with a hash of all of them, and its files. */
async function everythingOf(id: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const t of await tables('public')) {
    const r = await asOwner(`select count(*)::int as n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as hash from ${t} x where ${t === 'administrations' ? 'id' : 'administration_id'} = $1`, [id]);
    out[t] = r.rows[0];
  }
  for (const key of (await getStorage().listAdministration(id)).sort()) out[key] = createHash('sha256').update(await getStorage().get(key)).digest('hex');
  return out;
}
const authOf = async (userId: string) => {
  const rows: Record<string, unknown> = { users: (await asOwner('select x::text from auth.users x where id = $1', [userId])).rows };
  for (const t of ['passkeys', 'sessions', 'oauth_consents', 'oauth_refresh_tokens', 'oauth_access_tokens']) rows[t] = (await asOwner(`select x::text from auth.${t} x where user_id = $1 order by 1`, [userId])).rows;
  return rows;
};

/** An app somebody connected to an administration: consent, tokens, and a code that was not exchanged yet. */
async function connectApp(userId: string, administrationId: string, clientId: string): Promise<void> {
  await asOwner(
    `insert into auth.oauth_clients (id, client_id, redirect_uris, user_id, created_at, updated_at) values ($1, $2, '{https://app.example/cb}', $3, now(), now()) on conflict do nothing`,
    [randomUUID(), clientId, userId],
  );
  const refresh = randomUUID();
  await asOwner(`insert into auth.oauth_consents (id, client_id, user_id, reference_id, scopes, created_at, updated_at) values ($1, $2, $3, $4, '{read}', now(), now())`, [randomUUID(), clientId, userId, administrationId]);
  await asOwner(`insert into auth.oauth_refresh_tokens (id, token, client_id, user_id, reference_id, expires_at, created_at, scopes) values ($1, $1, $2, $3, $4, now() + interval '1 day', now(), '{read}')`, [refresh, clientId, userId, administrationId]);
  await asOwner(`insert into auth.oauth_access_tokens (id, token, client_id, user_id, reference_id, refresh_id, expires_at, created_at, scopes) values ($1, $1, $2, $3, $4, $5, now() + interval '1 day', now(), '{read}')`, [randomUUID(), clientId, userId, administrationId, refresh]);
  await asOwner(`insert into auth.verifications (id, identifier, value, expires_at, created_at, updated_at) values ($1, $1, $2, now() + interval '5 minutes', now(), now())`, [
    randomUUID(), JSON.stringify({ type: 'authorization_code', userId, referenceId: administrationId, query: { client_id: clientId } }),
  ]);
}
const passkey = (userId: string) =>
  asOwner(`insert into auth.passkeys (id, name, public_key, user_id, credential_id, counter, device_type, backed_up, created_at) values ($1, 'Test', 'key', $2, $1, 0, 'singleDevice', false, now())`, [randomUUID(), userId]);

/** A mail about an invoice of this administration, and an own text for it. */
async function mailSomething(ctx: Ctx): Promise<void> {
  const invoiceId = (await asOwner<{ id: string }>(`select id from sales_invoices where administration_id = $1 and status = 'final' and not is_imported limit 1`, [ctx.administrationId])).rows[0]!.id;
  await saveMailTemplate(ctx, { kind: 'invoice', language: 'nl', subject: 'Factuur {factuurnummer}', body: 'Bij deze.' });
  const mail = mailToFolder();
  await updateAdministration(ctx, { email: 'info@example.test' });
  await mailInvoice(ctx, { invoiceId, to: `klant-${ctx.administrationId}@example.test`, subject: 'Factuur', body: 'Bij deze.', sequenceNo: 1 });
  mail.off();
}

/** Two fiscal years of a vof, one of them closed, with every kind of data the app has except an imported auditfile. */
async function fullAdministration(name: string): Promise<Ctx> {
  const ctx = await createPartnership({ ...TWO_PARTNERS, name });
  const client = await connect(ctx);
  try {
    await bookPartnershipYear(ctx, client, TWO_PARTNERS, 2024);
    await closeQuartersOf(ctx, TWO_PARTNERS, 2024);
    const ids = await partnerIds(client);
    await closeFiscalYear(ctx, { year: 2024, distribution: Object.entries(two['2024'].distribution).map(([partner, amountCents]) => ({ partnerId: ids.get(partner)!, amountCents })) });
    await bookPartnershipYear(ctx, client, TWO_PARTNERS, 2025);
  } finally {
    await client.close();
  }
  const revenue = await accountId(ctx.administrationId, '8000');
  await createProduct(ctx, { name: 'Uur', unitPriceCents: 10000, vatCodeId: await vatCodeId(ctx.administrationId, 'V21'), revenueAccountId: revenue });
  await createBookingRule(ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'cloudhost', direction: 'out', ledgerAccountId: await accountId(ctx.administrationId, '4900'), vatCodeId: await vatCodeId(ctx.administrationId, 'I21') });
  await asOwner(`insert into contact_ibans (administration_id, contact_id, iban) select administration_id, id, 'NL02XBNK0000000001' from contacts where administration_id = $1 limit 1`, [ctx.administrationId]);
  await inviteMember(ctx, await createSession(ctx.userId, { administrationId: ctx.administrationId }), { name: 'Nog Niet', email: `open-${randomUUID()}@example.test`, role: 'viewer' });
  // With a booked transaction, where the app may not take it away any more.
  const booked = await asOwner<{ id: string }>('select id from bank_transactions where administration_id = $1 and journal_entry_id is not null limit 1', [ctx.administrationId]);
  await attachEntryDocument(ctx, { target: { bankTransactionId: booked.rows[0]!.id }, filename: 'contract.pdf', bytes: pdfBytes() });
  await keep(ctx, (c) => addCorrection(c, ctx, { lines: purchase(2100), on: 'q4', vatDate: '2025-01-15' }));
  await requestExport(ctx, { kind: 'documents_zip' });
  await mailSomething(ctx);
  return ctx;
}

const reports = async (ctx: Ctx) => [
  await getBalanceSheet(ctx, { date: '2025-12-31' }),
  await getProfitAndLoss(ctx, { year: 2025 }),
  await getVatReport(ctx, { year: 2025 }),
];

describe('deleting one of two full administrations', () => {
  let A: Ctx;
  let B: Ctx;
  /** In both; only in A; left A before; only in A now but in the audit log of B; accepted in A without doing anything. */
  let both: string, onlyA: string, leftA: string, knownInB: string;
  const appOfA = `https://app-${randomUUID()}.example/client.json`;
  let before: Record<string, unknown>;
  let beforeReports: unknown;
  let beforeAuth: unknown;
  let result: Awaited<ReturnType<typeof remove>>;

  beforeAll(async () => {
    A = await fullAdministration('Weg Vof');
    B = await fullAdministration('Blijft Vof');
    onlyA = (await addPerson(A.administrationId, 'viewer')).userId;
    both = (await addPerson(A.administrationId, 'bookkeeper')).userId;
    await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'viewer')`, [B.administrationId, both]);
    [leftA, knownInB] = [await createUser('Vertrokken'), await createUser('Bekend bij B')];
    const log = (administrationId: string, userId: string) =>
      asOwner(`insert into audit_log (administration_id, actor_user_id, source, action, entity_type, request_id) values ($1, $2, 'ui', 'contact.create', 'contact', $3)`, [administrationId, userId, randomUUID()]);
    await log(A.administrationId, leftA);
    await log(B.administrationId, knownInB);
    await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'viewer')`, [A.administrationId, knownInB]);
    for (const u of [both, onlyA, knownInB]) await passkey(u);
    await connectApp(onlyA, A.administrationId, appOfA);
    await connectApp(both, A.administrationId, appOfA);
    await connectApp(both, B.administrationId, appOfA);
    await connectApp(B.userId, B.administrationId, appOfA);
    // Only now: another test cleans up old apps that nobody is connected to.
    await asOwner(`update auth.oauth_clients set created_at = now() - interval '2 days', updated_at = now() - interval '2 days' where client_id = $1`, [appOfA]);
    before = await everythingOf(B.administrationId);
    beforeReports = await reports(B);
    beforeAuth = await authOf(B.userId);
  }, 120_000);

  it('the administration that goes has something in every table, except the imported history', async () => {
    const all = await everythingOf(A.administrationId);
    // The Belgian tables stay empty in a Dutch administration: belgium/read-only-and-deletion.test.ts.
    const empty = (await tables('public')).filter((t) => (all[t] as { n: number }).n === 0 && !BELGIAN_TABLES.includes(t));
    expect(empty).toEqual(['deleted_administrations', 'ledger_imports', 'management_commands', 'read_only_administrations']);
    expect((await getStorage().listAdministration(A.administrationId)).length).toBeGreaterThan(5);
  });

  it('shows what would go, and changes nothing', async () => {
    const p = await withOwner((db) => previewDeletion(db, getStorage(), A.administrationId));
    const n = async (t: string) => (await asOwner(`select 1 from ${t} where administration_id = $1`, [A.administrationId])).rowCount;
    expect(p).toEqual({
      name: 'Weg Vof', readOnlySince: null, journalEntries: await n('journal_entries'), salesInvoices: await n('sales_invoices'), purchaseDocuments: await n('purchase_documents'),
      documents: await n('documents'), files: await n('documents'), members: 4, removedUsers: 3,
    });
    expect((await asOwner('select 1 from administrations where id = $1', [A.administrationId])).rowCount).toBe(1);
  });

  it('takes all of it, and leaves the id and the moment', async () => {
    const files = (await getStorage().listAdministration(A.administrationId)).length;
    result = await remove(A.administrationId);
    expect(result).toMatchObject({ removedUsers: 3, removedFiles: files });
    expect(await mentions(A.administrationId)).toEqual(['public.deleted_administrations']);
    expect(await getStorage().listAdministration(A.administrationId)).toEqual([]);
    const left = await asOwner('select * from deleted_administrations where administration_id = $1', [A.administrationId]);
    expect(Object.keys(left.rows[0]!)).toEqual(['administration_id', 'deleted_at', 'deleted_xact', 'files_deleted_at']);
    expect(left.rows[0]).toMatchObject({ deleted_at: result.deletedAt, files_deleted_at: expect.any(Date) });
  });

  it('takes the accounts that belong to nothing else, and no others', async () => {
    for (const u of [A.userId, onlyA, leftA]) expect(await mentions(u), u).toEqual([]);
    expect((await asOwner('select 1 from auth.users where id = any($1)', [[both, knownInB, B.userId]])).rowCount).toBe(3);
    expect((await asOwner('select 1 from auth.passkeys where user_id = any($1)', [[both, knownInB]])).rowCount).toBe(2);
  });

  it('ends the connections with it, and keeps those with the other administration', async () => {
    const refs = await asOwner<{ r: string }>('select reference_id as r from auth.oauth_consents where client_id = $1 union all select reference_id from auth.oauth_refresh_tokens where client_id = $1 union all select reference_id from auth.oauth_access_tokens where client_id = $1', [appOfA]);
    expect(refs.rows.map((x) => x.r)).toEqual(Array.from({ length: 6 }, () => B.administrationId));
    // First connected by somebody who is gone, and touched, so that it stays known while a token could still be valid.
    const app = await asOwner<{ user_id: string | null; recent: boolean }>(`select user_id, updated_at > now() at time zone 'UTC' - interval '5 minutes' as recent from auth.oauth_clients where client_id = $1`, [appOfA]);
    expect(app.rows).toEqual([{ user_id: null, recent: true }]);
    expect((await asOwner('select active_administration_id as a from auth.sessions where user_id = $1', [both])).rows).toEqual([{ a: null }]);
  });

  it('left the other administration exactly as it was: every row, every file, every figure, every sign-in', async () => {
    expect(await everythingOf(B.administrationId)).toEqual(before);
    expect(await reports(B)).toEqual(beforeReports);
    expect(await authOf(B.userId)).toEqual(beforeAuth);
    const client = await connect(B);
    expect(await callTool(client, 'get_administration', {})).toMatchObject({ name: 'Blijft Vof' });
    await client.close();
  });

  it('an access token that is still valid opens nothing any more', async () => {
    const answer = await connect(A).then((c) => callTool(c, 'get_administration', {})).then(() => 'opened', (e: unknown) => String(e));
    expect(answer).not.toBe('opened');
  });

  it('again gives the same moment, and another id is not found', async () => {
    expect(await remove(A.administrationId)).toEqual({ deletedAt: result.deletedAt, removedUsers: null, removedFiles: 0 });
    await expect(remove(randomUUID())).rejects.toMatchObject({ code: 'not_found' });
  });
});

it('takes an administration with imported history', async () => {
  const t = await createTenant('Met auditfile');
  await importAuditfile(t.ctx, miniXaf({ startDate: '2025-01-01', opening: [['1300', 2000], ['0500', -2000]], txs: [{ date: '2025-04-10', lines: [['1300', 10000, 'A'], ['8000', -10000]] }] }), 'weg.xaf');
  expect((await asOwner('select 1 from ledger_imports where administration_id = $1', [t.administrationId])).rowCount).toBe(1);
  await remove(t.administrationId);
  expect(await mentions(t.administrationId)).toEqual(['public.deleted_administrations']);
});

it('takes an administration that began with an opening balance', async () => {
  const t = await createTenant('Met beginbalans');
  await startWith(t.ctx, 2025, { '1000': 100, '1100': 12100, '1600': -200, '0500': -12000 }, { sales: [typedInvoice('V-1', 12100)], purchases: [typedInvoice('I-1', 200, { contactName: 'Leverancier' })] });
  await remove(t.administrationId);
  expect(await mentions(t.administrationId)).toEqual(['public.deleted_administrations']);
});

describe('what may never be deleted', () => {
  /** Runs it as the owner of the tables, in one transaction. */
  async function owner(...statements: [string, unknown[]][]): Promise<{ code: string; message: string } | null> {
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    try {
      await c.query('begin');
      for (const [text, values] of statements) await c.query(text, values);
      await c.query('commit');
      return null;
    } catch (e) {
      return e as { code: string; message: string };
    } finally {
      await c.end();
    }
  }

  it('stays impossible to delete by itself, also for the owner role, on every table that was protected', async () => {
    // Left out: record_change, which refuses nothing and records what is deleted (0039_record_changes.sql).
    const r = await asOwner<{ t: string; def: string }>(`
      select c.relname as t, pg_get_triggerdef(tg.oid) as def from pg_trigger tg join pg_class c on c.oid = tg.tgrelid join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and not tg.tgisinternal and tg.tgname not in ('a_read_only', 'record_change') and tg.tgtype & 8 <> 0 order by 1, tg.tgname`);
    expect(r.rows.map((x) => x.t)).toEqual([
      'audit_log', 'documents', 'entry_documents', 'fiscal_year_closings', 'invoice_emails', 'journal_entries', 'journal_lines', 'ledger_accounts', 'ledger_accounts', 'ledger_imports', 'manual_entries', 'partners',
      'period_locks', 'profit_distributions', 'purchase_document_lines', 'purchase_documents', 'record_changes', 'sales_invoice_lines', 'sales_invoices', 'vat_corrections', 'vat_returns',
    ]);
    for (const x of r.rows) expect(x.def).toMatch(/BEFORE DELETE ON public\.\w+ FOR EACH ROW WHEN \(\(NOT app\.is_being_deleted\(old\.administration_id\)\)\)/);
  });

  it('refuses a part of an administration, whatever says that it is being deleted', async () => {
    const [t, other] = [await createTenant('Niet half'), await createTenant('Een ander')];
    const id = t.administrationId;
    const mark: [string, unknown[]] = ['insert into deleted_administrations (administration_id) values ($1)', [id]];
    expect(await owner(['delete from audit_log where administration_id = $1', [id]])).toEqual(null); // nothing in it yet
    await asOwner(`insert into audit_log (administration_id, source, action, entity_type, request_id) select a, 'system', 'x', 'x', 'x' from unnest($1::uuid[]) a`, [[id, other.administrationId]]);
    expect(await owner(['delete from audit_log where administration_id = $1', [id]])).toMatchObject({ code: '23001', message: expect.stringContaining('rows are immutable') });
    expect(await owner(mark, ['delete from audit_log where administration_id = $1', [id]])).toMatchObject({ code: '23001', message: `Administration ${id} can only be deleted as a whole` });
    expect(await owner(mark, ['delete from audit_log where administration_id = $1', [other.administrationId]])).toMatchObject({ code: '23001', message: expect.stringContaining('rows are immutable') });
    // An update stays refused in that same transaction.
    expect(await owner(mark, [`update audit_log set action = 'y' where administration_id = $1`, [id]])).toMatchObject({ code: '23001', message: expect.stringContaining('UPDATE on audit_log') });
    expect((await asOwner('select 1 from audit_log where administration_id = any($1)', [[id, other.administrationId]])).rowCount).toBe(2);
  });

  it('refuses an administration that is not read-only', async () => {
    const t = await createTenant('Nog in gebruik');
    expect(await owner(['select app.delete_administration($1)', [t.administrationId]])).toMatchObject({ code: '55000', message: expect.stringContaining('has to be read-only') });
    expect(await owner(['select app.delete_administration($1)', [randomUUID()]])).toMatchObject({ code: 'P0002' });
  });

  it('is nothing the app, auth or backup role can do', async () => {
    const t = await createTenant('Niet door de app');
    await switchReadOnly(t.administrationId, true);
    const context = { userId: t.userId, administrationId: t.administrationId };
    for (const statement of [`select app.delete_administration('${t.administrationId}')`, `select app.users_only_in('${t.administrationId}')`, `insert into deleted_administrations (administration_id) values ('${t.administrationId}')`, 'delete from deleted_administrations', 'delete from administrations']) {
      expect(await inAppTransaction(context, async (c) => void (await c.query(statement))), statement).toMatchObject({ code: '42501' });
    }
    for (const url of [process.env.DATABASE_AUTH_URL, process.env.DATABASE_BACKUP_URL]) {
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      await expect(c.query('select app.delete_administration($1)', [t.administrationId])).rejects.toMatchObject({ code: '42501' });
      await c.end();
    }
    const c = await appClient();
    expect((await c.query('select * from deleted_administrations')).rows).toEqual([]);
    await c.end();
  });
});

describe('something goes wrong or happens at the same time', () => {
  it('finishes the files when it stopped after the database', async () => {
    const t = await createTenant('Onderbroken');
    const key = storageKey(t.administrationId, 'purchase', 'a'.repeat(64), 'pdf');
    const real = getStorage();
    await real.put(key, new Uint8Array([1]), 'application/pdf');
    const broken: ErasableStorage = { get: (k) => real.get(k), put: (k, b, m) => real.put(k, b, m), listAdministration: (id) => real.listAdministration(id), eraseAdministration: () => Promise.reject(new Error('storage is gone')) };
    await expect(remove(t.administrationId, broken)).rejects.toThrow('storage is gone');
    expect(await mentions(t.administrationId)).toEqual(['public.deleted_administrations']);
    expect(await real.listAdministration(t.administrationId)).toEqual([key]);
    expect((await withOwner(listUnfinishedDeletions)).map((u) => u.id)).toContain(t.administrationId);
    expect(await withOwner((db) => previewDeletion(db, real, t.administrationId))).toBeNull();
    expect(await remove(t.administrationId)).toMatchObject({ removedUsers: null, removedFiles: 1 });
    expect(await real.listAdministration(t.administrationId)).toEqual([]);
    expect((await withOwner(listUnfinishedDeletions)).map((u) => u.id)).not.toContain(t.administrationId);
  });

  it('changes nothing when the storage cannot be reached', async () => {
    const t = await createTenant('Geen opslag');
    const down: ErasableStorage = { ...getStorage(), listAdministration: () => Promise.reject(new Error('no route')) } as ErasableStorage;
    await expect(withOwner((db) => previewDeletion(db, down, t.administrationId))).rejects.toThrow('no route');
    expect((await asOwner('select 1 from administrations where id = $1', [t.administrationId])).rowCount).toBe(1);
  });

  it('takes a file that a busy request stored just after it', async () => {
    const t = await createTenant('Net te laat');
    const real = getStorage();
    let lists = 0;
    const late: ErasableStorage = {
      get: (k) => real.get(k), put: (k, b, m) => real.put(k, b, m), eraseAdministration: (id) => real.eraseAdministration(id),
      listAdministration: async (id) => {
        if (++lists === 2) await real.put(storageKey(id, 'export', 'b'.repeat(64), 'pdf'), new Uint8Array([1]), 'application/pdf');
        return real.listAdministration(id);
      },
    };
    expect(await remove(t.administrationId, late)).toMatchObject({ removedFiles: 1 });
    expect(await real.listAdministration(t.administrationId)).toEqual([]);
  });

  /** Waits until somebody waits for this connection. */
  const waitedFor = async (pid: number) => {
    for (let i = 0; i < 100; i++) {
      if ((await asOwner('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])).rowCount) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('nobody waits');
  };

  it('gives no file to an export that was busy when the rows went', async () => {
    const t = await createTenant('Export op de laatste dag');
    await switchReadOnly(t.administrationId, true);
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    const pid = (await c.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid;
    await c.query('begin');
    await c.query('select app.delete_administration($1)', [t.administrationId]);
    // It still sees the administration, and is ready to store the zip.
    const busy = requestExport(t.ctx, { kind: 'tables_csv' }).then(() => 'stored', (e: { code?: string }) => e.code);
    await waitedFor(pid);
    expect(await getStorage().listAdministration(t.administrationId)).toEqual([]);
    await c.query('commit');
    await c.end();
    expect(await busy).toBe('not_found');
    expect(await getStorage().listAdministration(t.administrationId)).toEqual([]);
  });

  it('lets a booking that is busy finish first', async () => {
    const t = await createTenant('Nog bezig');
    const c = await appClient();
    await c.query('begin');
    await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [t.userId, t.administrationId]);
    await c.query(`insert into contacts (administration_id, company_name) values ($1, 'Eerste')`, [t.administrationId]);
    const removal = remove(t.administrationId);
    await waitedFor((await c.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid);
    await c.query(`insert into contacts (administration_id, company_name) values ($1, 'Tweede')`, [t.administrationId]);
    await c.query('commit');
    await c.end();
    expect(await removal).toMatchObject({ removedUsers: 1 });
    expect(await mentions(t.administrationId)).toEqual(['public.deleted_administrations']);
  });

  it('keeps the account of somebody who gets access elsewhere at that moment', async () => {
    const [t, elsewhere] = [await createTenant('Overstapper'), await createTenant('Nieuwe plek')];
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    await c.query('begin');
    await c.query(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'viewer')`, [elsewhere.administrationId, t.userId]);
    const removal = remove(t.administrationId);
    await waitedFor((await c.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid);
    await c.query('commit');
    await c.end();
    expect(await removal).toMatchObject({ removedUsers: 0 });
    expect((await asOwner('select administration_id as a from memberships where user_id = $1', [t.userId])).rows).toEqual([{ a: elsewhere.administrationId }]);
  });

  it('two at the same time delete it once', async () => {
    const t = await createTenant('Dubbel weg');
    const both = await Promise.allSettled([remove(t.administrationId), remove(t.administrationId)]);
    expect(both.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await mentions(t.administrationId)).toEqual(['public.deleted_administrations']);
    expect(await remove(t.administrationId)).toMatchObject({ removedUsers: null });
  });

  it('an invitation link of it opens nothing any more', async () => {
    const t = await createTenant('Uitnodiging weg');
    const { url } = await inviteMember(t.ctx, await createSession(t.userId), { name: 'Bo', email: `bo-${randomUUID()}@example.test`, role: 'viewer' });
    await remove(t.administrationId);
    const hash = createHash('sha256').update(tokenOf(url)).digest('hex');
    expect((await asOwner('select * from app.invitation_by_token($1)', [hash])).rows).toEqual([]);
  });
});

describe('the document storage', () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const key = (id: string, n: number) => storageKey(id, n % 2 ? 'purchase' : 'export', String(n).repeat(64), 'pdf');
  const bytes = new Uint8Array([1, 2, 3]);

  async function check(storage: ErasableStorage): Promise<void> {
    for (const n of [1, 2, 3, 4, 5]) await storage.put(key(a, n), bytes, 'application/pdf');
    await storage.put(key(b, 1), bytes, 'application/pdf');
    expect((await storage.listAdministration(a)).sort()).toEqual([1, 2, 3, 4, 5].map((n) => key(a, n)).sort());
    await storage.eraseAdministration(a);
    expect(await storage.listAdministration(a)).toEqual([]);
    expect(await storage.listAdministration(b)).toEqual([key(b, 1)]);
    expect(await storage.get(key(b, 1))).toEqual(bytes);
    await storage.eraseAdministration(a); // nothing left is fine
    for (const wrong of ['', '.', '..', a.slice(0, 8), `${a}/../${b}`, a.toUpperCase(), '*']) {
      await expect(storage.eraseAdministration(wrong), wrong).rejects.toThrow('Invalid administration id');
      await expect(storage.listAdministration(wrong), wrong).rejects.toThrow('Invalid administration id');
    }
  }

  it('in a local folder', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'daelder-storage-'));
    try {
      const storage = new LocalStorage(root);
      expect(await storage.listAdministration(a)).toEqual([]);
      await storage.put(key(a, 1), bytes);
      // Half a file of a put that was stopped.
      await writeFile(path.join(root, `${key(a, 1)}.1.2.tmp`), 'x');
      expect(await storage.listAdministration(a)).toHaveLength(2);
      await storage.eraseAdministration(a);
      await check(storage);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('in S3, over more than one page, and again after a refusal', async () => {
    const s3 = await startFakeS3('boeken');
    try {
      const storage = new S3Storage('boeken', { endpoint: s3.endpoint, region: 'eu-test-1', accessKeyId: 'test', secretAccessKey: 'test' });
      await check(storage);
      for (const n of [1, 2, 3]) await storage.put(key(a, n), bytes, 'application/pdf');
      s3.refuses((method, k) => method === 'DELETE' && k === key(a, 2));
      await expect(storage.eraseAdministration(a)).rejects.toThrow('Access Denied');
      expect(await storage.listAdministration(a)).toContain(key(a, 2));
      s3.refuses(undefined);
      await storage.eraseAdministration(a);
      expect([...s3.objects.keys()]).toEqual([key(b, 1)]);
    } finally {
      await s3.close();
    }
  });
});

describe('scripts/delete-administration.ts', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  function script(args: string[], input = ''): Promise<{ code: number | null; out: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(path.join(root, 'node_modules/.bin/tsx'), ['scripts/delete-administration.ts', ...args], { cwd: root, env: { ...process.env, DATABASE_OWNER_URL: ownerUrl() } });
      let out = '';
      for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => (out += d.toString()));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out }));
      child.stdin.end(input);
    });
  }

  it('deletes only after the name is typed over', async () => {
    const t = await createTenant('Café  De Hoek BV');
    const target = ['--administration', t.administrationId];
    const exists = async () => (await asOwner('select 1 from administrations where id = $1', [t.administrationId])).rowCount === 1;
    const [list, nothing, wrong] = await Promise.all([script([]), script(target), script(target, 'Cafe De Hoek BV\n')]);
    expect(list).toMatchObject({ code: 0, out: expect.stringContaining(t.administrationId) });
    for (const r of [nothing, wrong]) expect(r).toMatchObject({ code: 1, out: expect.stringContaining('Er is niets gewijzigd.') });
    expect(wrong.out).toContain('is nog in gebruik');
    expect(wrong.out).toContain('1 account dat nergens anders bij hoort');
    expect(await exists()).toBe(true);
    expect((await asOwner('select 1 from read_only_administrations where administration_id = $1', [t.administrationId])).rowCount).toBe(0);

    const done = await script(target, 'Café De Hoek BV\n');
    expect(done).toMatchObject({ code: 0, out: expect.stringMatching(/Verwijderd op .*, met 0 bestanden en 1 account\. Id: /) });
    expect(await exists()).toBe(false);
    // Without a question: there is no name any more.
    expect(await script(target)).toMatchObject({ code: 0, out: expect.stringContaining('was al verwijderd op') });
  });

  it('refuses half a question and an unknown id', async () => {
    const [bad, option, unknown] = await Promise.all([script(['--administration', 'x']), script(['--ja']), script(['--administration', randomUUID()], 'x\n')]);
    expect([bad.code, option.code, unknown.code]).toEqual([64, 64, 1]);
    expect(unknown.out).toContain('niet gevonden');
  });

  it('is part of the image', async () => {
    const [pkg, entry] = await Promise.all([readFile(path.join(root, 'package.json'), 'utf8'), readFile(path.join(root, 'docker/daelder.sh'), 'utf8')]);
    expect((JSON.parse(pkg) as { scripts: Record<string, string> }).scripts['build:ops']).toContain('scripts/delete-administration.ts');
    expect(entry).toContain('delete-administration) exec node /app/ops/delete-administration.mjs "$@" ;;');
  });
});
