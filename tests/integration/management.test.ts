import '../helpers/storage';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MANAGEMENT_FUNCTIONS, assertSafeManagementRole, bootstrapDatabase, dropDatabase, grantManagement, ownerDb, revokeManagement, runMigrations } from '../../src/db/admin';
import { createBackup, restoreBackup } from '../../src/db/backup';
import { closePools } from '../../src/db/pools';
import { createAdministration } from '../../src/db/seed';
import { resolveInvitation } from '../../src/lib/invitations';
import { assertManagementKey, createManagementServer } from '../../src/lib/management-server';
import { type ErasableStorage, LocalStorage, getStorage } from '../../src/lib/storage';
import { listAuditLog } from '../../src/services/audit-log';
import { createContact } from '../../src/services/contacts';
import { requestExport } from '../../src/services/export';
import { createManagement } from '../../src/services/management';
import { acceptInvitation } from '../../src/services/members';
import { SoftBrowser, createSoftPasskey } from '../helpers/authenticator';
import { appClient, asOwner, createTenant, inAppTransaction, ownerUrl } from '../helpers/db';
import { startGuardedServer } from '../helpers/guarded-server';
import { createSession, roleOf, tokenOf } from '../helpers/members';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { switchReadOnly } from '../helpers/read-only';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// SPEC.md point 15, PLAN.md phase 16: what another program can do through the management link, and what it cannot.

const KEY = randomBytes(32).toString('hex');
const VERSION = '9.8.7';

/** As DATABASE_MANAGEMENT_URL, in this database and under this user. */
function managementUrl(database = TEST_DATABASE, user = 'frugalbird_management_test'): string {
  const url = new URL(testRoleUrls().ownerUrl);
  [url.username, url.password, url.pathname] = [user, 'management-test-password', `/${database}`];
  return url.toString();
}

let db: pg.Pool;
let app: Awaited<ReturnType<typeof startGuardedServer>>;
const log: string[] = [];
const closers: (() => Promise<unknown>)[] = [];

/** The link as the script starts it, with this storage. */
async function startLink(storage: ErasableStorage = getStorage()): Promise<string> {
  const server = createManagementServer({ key: KEY, log: (l) => log.push(l), management: createManagement({ db, storage, appUrl: process.env.APP_URL!, version: VERSION, pauseMs: 5 }) });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
let base: string;

beforeAll(async () => {
  await bootstrapDatabase({ ...testRoleUrls(), managementUrl: managementUrl() });
  await grantManagement(ownerUrl(), managementUrl());
  db = new pg.Pool({ connectionString: managementUrl(), max: 5 });
  app = await startGuardedServer();
  base = await startLink();
});
afterAll(async () => {
  for (const close of closers) await close();
  await db.end();
  await app.close();
  await closePools();
});

const newKey = (): string => randomUUID();
interface Answer {
  status: number;
  body: Record<string, unknown>;
}
async function ask(method: string, url: string, opts: { key?: string; body?: unknown; at?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  const res = await fetch(`${opts.at ?? base}${url}`, {
    method,
    headers: { authorization: `Bearer ${KEY}`, ...(opts.key ? { 'idempotency-key': opts.key } : {}), ...opts.headers },
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  });
  expect(res.headers.get('cache-control')).toBe('no-store');
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const person = () => ({ name: 'Eva Eigenaar', email: `${randomUUID().slice(0, 12)}@example.test` });
const create = (body: unknown = person(), key = newKey()) => ask('POST', '/v1/administrations', { key, body });
const readOnly = (id: string, on: boolean, key = newKey()) => ask('PUT', `/v1/administrations/${id}/read-only`, { key, body: { on } });
const remove = (id: string, key = newKey(), at?: string) => ask('DELETE', `/v1/administrations/${id}`, { key, at });
const status = async (id: string) => (await ask('GET', `/v1/administrations/${id}`)).body;
const refused = (code: string, httpStatus: number) => ({ status: httpStatus, body: { error: code } });
const linkToken = (a: Answer) => tokenOf(a.body.startLink as string);
const browser = () => new SoftBrowser(process.env.APP_URL!, app.url);

/** An administration with an owner and a stored document, as if it was made through the link. */
async function known(name: string) {
  const t = await createTenant(name);
  await completeSeller(t.ctx);
  await finalInvoice(t.ctx, (await dutchCustomer(t.ctx)).id);
  await requestExport(t.ctx, { kind: 'tables_csv' });
  await asOwner(`insert into management_commands (key, administration_id, command) values ($1, $2, 'create')`, [randomUUID(), t.administrationId]);
  expect((await getStorage().listAdministration(t.administrationId)).length).toBeGreaterThan(0);
  return t;
}
const readOnlyFor = (id: string, hours: number) => asOwner(`update read_only_administrations set since = now() - make_interval(hours => $2) where administration_id = $1`, [id, hours]);

async function everythingOf(id: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { files: (await getStorage().listAdministration(id)).sort() };
  for (const { t } of (await asOwner<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'public'`)).rows) {
    out[t] = (await asOwner(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as hash from ${t} x where ${t === 'administrations' ? 'id' : 'administration_id'} = $1`, [id])).rows[0];
  }
  return out;
}

describe('the key and the database role', () => {
  it('needs a key of at least 32 bytes', () => {
    for (const bad of [undefined, '', 'x'.repeat(31)]) expect(() => assertManagementKey(bad)).toThrow(/at least 32 bytes/);
    expect(assertManagementKey('x'.repeat(32))).toHaveLength(32);
  });

  it('refuses every request without the right key, whatever it asks', async () => {
    const id = (await create()).body.administrationId as string;
    for (const authorization of ['', KEY, `Bearer ${KEY}x`, `Bearer ${KEY.slice(0, -1)}`, 'Bearer ', `Basic ${KEY}`]) {
      for (const [method, url] of [['GET', `/v1/administrations/${id}`], ['DELETE', `/v1/administrations/${id}`], ['POST', '/v1/administrations'], ['GET', '/nothing']] as const) {
        expect(await ask(method, url, { headers: { authorization }, key: newKey() }), `${authorization.slice(0, 7)} ${method}`).toEqual(refused('unauthorized', 401));
      }
    }
  });

  it('cannot touch a table, and can run its own functions only', async () => {
    const tables = await asOwner<{ t: string }>(`select schemaname || '.' || tablename as t from pg_tables where schemaname in ('public', 'auth', 'drizzle')`);
    expect(tables.rows.length).toBeGreaterThan(40);
    for (const { t } of tables.rows) for (const sql of [`select * from ${t} limit 1`, `delete from ${t}`]) await expect(db.query(sql), sql).rejects.toMatchObject({ code: '42501' });
    // Every function that runs as the owner, and every one it was given by name.
    const functions = await db.query<{ f: string }>(`
      select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('app', 'public', 'auth') and has_function_privilege(p.oid, 'EXECUTE')
         and (p.prosecdef or exists (select 1 from aclexplode(p.proacl) a join pg_roles r on r.oid = a.grantee where r.rolname = current_user))
         and p.prorettype <> 'trigger'::regtype order by 1`);
    expect(functions.rows.map((r) => r.f)).toEqual(MANAGEMENT_FUNCTIONS.map((f) => f.replaceAll(', ', ',')).sort());
  });

  it('starts under that role only', async () => {
    await expect(assertSafeManagementRole(db)).resolves.toBeUndefined();
    for (const url of [ownerUrl(), process.env.DATABASE_APP_URL, process.env.DATABASE_AUTH_URL, testRoleUrls().superuserUrl]) {
      const pool = new pg.Pool({ connectionString: url, max: 1 });
      await expect(assertSafeManagementRole(pool)).rejects.toThrow(/more rights/);
      await pool.end();
    }
    for (const user of ['ownerUrl', 'appUrl', 'superuserUrl'] as const) {
      await expect(bootstrapDatabase({ ...testRoleUrls(), managementUrl: testRoleUrls()[user] })).rejects.toThrow(/user of its own/);
    }
  });

  it('is out of reach for the app and the sign-in role', async () => {
    const auth = new pg.Client({ connectionString: process.env.DATABASE_AUTH_URL });
    await auth.connect();
    const c = await appClient();
    for (const client of [auth, c]) {
      for (const call of [`app.management_status('${randomUUID()}')`, `app.management_files_deleted('${randomUUID()}')`, `app.management_delete('k', '${randomUUID()}', 1)`, `app.set_read_only('${randomUUID()}', true)`, `app.delete_administration('${randomUUID()}')`]) {
        await expect(client.query(`select ${call}`), call).rejects.toMatchObject({ code: '42501' });
      }
      await client.end();
    }
  });
});

describe('requests', () => {
  it('that are not a command are refused', async () => {
    const id = randomUUID();
    for (const [method, url] of [['GET', '/'], ['GET', '/v1/administrations'], ['PUT', `/v1/administrations/${id}`], ['POST', `/v1/administrations/${id}/read-only`], ['GET', `/v1/administrations/${id}/read-only`],
      ['DELETE', '/v1/administrations'], ['GET', '/v1/administrations/..'], ['GET', `/v1/administrations/${id}?x=1`], ['GET', `/v1/administrations/${id}/read-only/x`], ['DELETE', `/v1/administrations/${id}/`]] as const) {
      expect(await ask(method, url, { key: newKey() }), `${method} ${url}`).toEqual(refused('unknown_command', 404));
    }
  });

  it('with input that does not fit are refused, and change nothing', async () => {
    const count = async () => (await asOwner<{ n: number }>('select count(*)::int as n from management_commands')).rows[0]!.n;
    const before = await count();
    const good = person();
    for (const body of [{}, [], null, 'null', { ...good, name: '' }, { ...good, name: 'a\u001bb' }, { ...good, name: 'x'.repeat(201) }, { ...good, email: 'geen adres' }, { ...good, role: 'owner' }, { name: good.name }]) {
      expect(await create(body), JSON.stringify(body)).toEqual(refused('invalid_input', 400));
    }
    for (const key of ['short', 'x'.repeat(101), 'eva@example.test-0123', '0123456789 01234567']) expect(await create(good, key), key).toEqual(refused('invalid_input', 400));
    expect(await ask('POST', '/v1/administrations', { body: good })).toEqual(refused('invalid_input', 400));
    expect(await create('{"name":')).toEqual(refused('invalid_json', 400));
    expect(await create({ ...good, name: 'x'.repeat(20_000) })).toEqual(refused('too_large', 413));
    expect(await ask('PUT', `/v1/administrations/${randomUUID()}/read-only`, { key: newKey(), body: { on: 'yes' } })).toEqual(refused('invalid_input', 400));
    expect(await count()).toBe(before);
  });

  it('about an administration that was not made through the link find nothing', async () => {
    const mine = await createTenant('Eigen boeken');
    const before = await everythingOf(mine.administrationId);
    for (const id of [mine.administrationId, randomUUID()]) {
      expect(await ask('GET', `/v1/administrations/${id}`)).toEqual(refused('not_found', 404));
      expect(await readOnly(id, true)).toEqual(refused('not_found', 404));
      expect(await remove(id)).toEqual(refused('not_found', 404));
    }
    expect(await everythingOf(mine.administrationId)).toEqual(before);
  });

  it('that fail for another reason say nothing about it', async () => {
    const broken = createManagementServer({
      key: KEY,
      log: (l) => log.push(l),
      management: { status: async () => { throw Object.assign(new Error('secret detail eva@example.test'), { code: 'XX000' }); } } as never,
    });
    await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise((resolve) => broken.close(resolve)));
    const at = `http://127.0.0.1:${(broken.address() as AddressInfo).port}`;
    expect(await ask('GET', `/v1/administrations/${randomUUID()}`, { at })).toEqual(refused('internal_error', 500));
    expect(JSON.parse(log.at(-1)!)).toMatchObject({ result: 'internal_error', error: 'Error', errorCode: 'XX000' });
    expect(log.at(-1)).not.toContain('secret');
  });
});

describe('making an administration', () => {
  it('gives the same one as create-user, without an owner, and a link for 24 hours', async () => {
    const who = person();
    const made = await create({ ...who, email: ` ${who.email.toUpperCase()} ` });
    expect(made).toEqual({ status: 200, body: { administrationId: expect.any(String), startLink: expect.stringContaining(`${process.env.APP_URL}/uitnodiging?token=`), startLinkExpiresAt: expect.any(String) } });
    const id = made.body.administrationId as string;
    const hours = (Date.parse(made.body.startLinkExpiresAt as string) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    const { db: owner, close } = ownerDb(ownerUrl());
    const twin = await owner.transaction((tx) => createAdministration(tx, { name: 'Nieuwe administratie', legalForm: null }));
    await close();
    const content = async (administrationId: string) => ({
      administration: (await asOwner(`select to_jsonb(a) - 'id' - 'created_at' - 'updated_at' - 'name' as a from administrations a where id = $1`, [administrationId])).rows,
      vat: (await asOwner(`select to_jsonb(v) - 'id' - 'administration_id' - 'created_at' - 'updated_at' as v from vat_codes v where administration_id = $1 order by code`, [administrationId])).rows,
      accounts: (await asOwner(`select to_jsonb(l) - 'id' - 'administration_id' - 'created_at' - 'updated_at' - 'default_vat_code_id' as l, v.code as vat from ledger_accounts l left join vat_codes v on v.id = l.default_vat_code_id where l.administration_id = $1 order by l.code`, [administrationId])).rows,
      members: (await asOwner('select 1 from memberships where administration_id = $1', [administrationId])).rowCount,
    });
    const mine = await content(id);
    expect(mine).toEqual(await content(twin));
    expect(mine.accounts.length).toBeGreaterThan(20);
    expect(await resolveInvitation(linkToken(made))).toEqual({ administrationName: expect.any(String), name: who.name, email: who.email, role: 'owner', invitedBy: null, hasAccount: false });
    // Only a hash of the link, and nobody exists yet.
    const row = await asOwner<{ all: string; hash: string }>('select i::text as all, token_hash as hash from invitations i where administration_id = $1', [id]);
    expect(row.rows[0]!.all).not.toContain(linkToken(made));
    expect(row.rows[0]!.hash).toBe(createHash('sha256').update(linkToken(made)).digest('hex'));
    expect((await asOwner('select 1 from auth.users where email = $1', [who.email])).rowCount).toBe(0);
    expect(await status(id)).toEqual({ exists: true, startLinkUsed: false, readOnlySince: null, deletedAt: null, filesDeletedAt: null, version: VERSION });
  });

  it('asked again gives a new link for the same one, and the old link stops working', async () => {
    const [who, key] = [person(), newKey()];
    const first = await create(who, key);
    await asOwner(`update invitations set expires_at = now() - interval '1 minute' where administration_id = $1`, [first.body.administrationId]);
    expect(await resolveInvitation(linkToken(first))).toBeNull();
    const again = await create(who, key);
    expect(again.body.administrationId).toBe(first.body.administrationId);
    const third = await create(who, key);
    expect(await resolveInvitation(linkToken(again))).toBeNull();
    expect(await resolveInvitation(linkToken(third))).toMatchObject({ email: who.email });
  });

  it('refuses the same key with other input or for another command', async () => {
    const [who, key] = [person(), newKey()];
    const made = await create(who, key);
    const id = made.body.administrationId as string;
    for (const other of [{ ...who, name: 'Iemand Anders' }, person()]) expect(await create(other, key)).toEqual(refused('key_reused', 409));
    expect(await readOnly(id, true, key)).toEqual(refused('key_reused', 409));
    expect(await remove(id, key)).toEqual(refused('key_reused', 409));
    expect(await resolveInvitation(linkToken(made))).not.toBeNull();
    // And the other way round, for the wrong administration.
    const other = (await create()).body.administrationId as string;
    const lock = newKey();
    expect((await readOnly(id, true, lock)).status).toBe(200);
    for (const a of [await readOnly(id, false, lock), await readOnly(other, true, lock), await create(who, lock)]) expect(a).toEqual(refused('key_reused', 409));
    expect((await status(other)).readOnlySince).toBeNull();
  });

  it('names the administration when asked, and only the first time', async () => {
    const [who, key] = [person(), newKey()];
    const made = await create({ ...who, administrationName: '  Bakkerij Zonneveld ' }, key);
    const nameOf = async () => (await asOwner<{ name: string }>('select name from administrations where id = $1', [made.body.administrationId])).rows[0]!.name;
    expect(made.status).toBe(200);
    expect(await nameOf()).toBe('Bakkerij Zonneveld');
    expect((await create({ ...who, administrationName: 'Iets anders' }, key)).body.administrationId).toBe(made.body.administrationId);
    expect(await nameOf()).toBe('Bakkerij Zonneveld');
    for (const administrationName of ['', '  ', 'x'.repeat(201), 'Bak\u0007kerij', 5]) expect(await create({ ...person(), administrationName })).toEqual(refused('invalid_input', 400));
  });

  it('at the same time under one key makes one, with one link that works', async () => {
    const [who, key] = [person(), newKey()];
    const answers = await Promise.all(Array.from({ length: 5 }, () => create(who, key)));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(answers.map((a) => a.body.administrationId)).size).toBe(1);
    const works = await Promise.all(answers.map((a) => resolveInvitation(linkToken(a))));
    expect(works.filter(Boolean)).toHaveLength(1);
  });
});

describe('the start link', () => {
  it('makes a new person the owner, once', async () => {
    const [who, key] = [person(), newKey()];
    const made = await create(who, key);
    const id = made.body.administrationId as string;
    const [web, passkey] = [browser(), createSoftPasskey()];
    expect((await web.register(passkey, linkToken(made))).status).toBe(200);
    expect((await web.signIn(passkey)).status).toBe(200);
    const userId = (await web.session())!.user.id;
    expect(await roleOf(id, userId)).toBe('owner');
    expect(await status(id)).toMatchObject({ exists: true, startLinkUsed: true });

    expect((await browser().register(createSoftPasskey(), linkToken(made))).status).toBe(400);
    // No second way in: asking again gives no link any more.
    expect(await create(who, key)).toEqual({ status: 200, body: { administrationId: id, startLink: null, startLinkExpiresAt: null } });
    expect((await asOwner('select 1 from invitations where administration_id = $1 and accepted_at is null and revoked_at is null', [id])).rowCount).toBe(0);
  });

  it('never opens an account that is there already: that person signs in with their own passkey', async () => {
    const there = await createTenant('Heeft al boeken');
    const [{ email } = { email: '' }] = (await asOwner<{ email: string }>('select email from auth.users where id = $1', [there.userId])).rows;
    const made = await create({ name: 'Heeft al boeken', email });
    const id = made.body.administrationId as string;
    const token = linkToken(made);
    expect(await resolveInvitation(token)).toMatchObject({ hasAccount: true });
    expect((await browser().register(createSoftPasskey(), token)).status).toBe(400);
    expect((await asOwner('select 1 from auth.passkeys where user_id = $1', [there.userId])).rowCount).toBe(0);

    const stranger = await createTenant('Vreemde');
    await expect(acceptInvitation(await createSession(stranger.userId), { token })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(acceptInvitation(await createSession(there.userId, { minutesAgo: 11 }), { token })).rejects.toMatchObject({ code: 'forbidden' });
    expect(await status(id)).toMatchObject({ startLinkUsed: false });
    expect(await acceptInvitation(await createSession(there.userId), { token })).toEqual({ administrationId: id });
    expect(await roleOf(id, there.userId)).toBe('owner');
    expect(await roleOf(there.administrationId, there.userId)).toBe('owner');
  });

  it('waits while the administration is read-only', async () => {
    const [who, key] = [person(), newKey()];
    const made = await create(who, key);
    const id = made.body.administrationId as string;
    await readOnly(id, true);
    expect(await resolveInvitation(linkToken(made))).toBeNull();
    expect(await create(who, key)).toEqual(refused('read_only', 409));
    await readOnly(id, false);
    expect(await resolveInvitation(linkToken(made))).not.toBeNull();
  });

  it('cannot be made in the app: an owner invites no other owner', async () => {
    const t = await createTenant('Geen startlink');
    const s = await createSession(t.userId, { administrationId: t.administrationId });
    const e = await inAppTransaction({ userId: t.userId, administrationId: t.administrationId }, async (c) =>
      void (await c.query(`select * from app.create_invitation($1, 'Bo', 'bo@example.test', 'owner', $2)`, [s.token, randomBytes(32).toString('hex')])));
    expect(e).toMatchObject({ code: '23514' });
  });
});

describe('switching read-only', () => {
  it('stops and releases one administration, and the owner sees it', async () => {
    const [A, B] = [await known('Stil BV'), await known('Loopt door BV')];
    const before = await everythingOf(B.administrationId);
    const contact = { companyName: 'Klant' };
    const on = await readOnly(A.administrationId.toUpperCase(), true);
    expect(on).toEqual({ status: 200, body: { readOnlySince: expect.any(String) } });
    await expect(createContact(A.ctx, contact)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await status(A.administrationId)).toMatchObject(on.body);
    expect(await everythingOf(B.administrationId)).toEqual(before);
    // Another request for the same: since when stays what it was.
    expect((await readOnly(A.administrationId, true)).body).toEqual(on.body);
    expect(await readOnly(A.administrationId, false)).toEqual({ status: 200, body: { readOnlySince: null } });
    await expect(createContact(A.ctx, contact)).resolves.toBeDefined();
    const actions = (await listAuditLog(A.ctx)).items.map((l) => l.action).filter((a) => a.startsWith('administration.read_only'));
    expect(actions).toEqual(['administration.read_only_off', 'administration.read_only_on']);
  });

  it('repeated late gives the first answer and does not switch it back', async () => {
    const id = (await known('Late herhaling')).administrationId;
    const key = newKey();
    const on = await readOnly(id, true, key);
    await readOnly(id, false);
    expect(await readOnly(id, true, key)).toEqual(on);
    expect(await status(id)).toMatchObject({ readOnlySince: null });
  });
});

describe('deleting', () => {
  it('is refused until the administration was read-only for 30 days without a break', async () => {
    const id = (await known('Te vroeg BV')).administrationId;
    const key = newKey();
    expect(await remove(id, key)).toEqual(refused('not_read_only', 409));
    await readOnly(id, true);
    await readOnlyFor(id, 29 * 24);
    const early = await remove(id, key);
    expect(early).toEqual({ status: 409, body: { error: 'too_early', possibleAt: expect.any(String) } });
    expect(Math.abs(Date.parse(early.body.possibleAt as string) - Date.now() - 86_400_000)).toBeLessThan(60_000);
    await readOnlyFor(id, 30 * 24 - 1);
    expect((await remove(id, key)).body.error).toBe('too_early');
    // A break: it counts from the start again.
    await readOnlyFor(id, 40 * 24);
    await switchReadOnly(id, false);
    expect(await remove(id, key)).toEqual(refused('not_read_only', 409));
    await switchReadOnly(id, true);
    expect((await remove(id, key)).body.error).toBe('too_early');
    expect(await status(id)).toMatchObject({ exists: true, deletedAt: null });
    // The key was never used up by all of that.
    await readOnlyFor(id, 30 * 24);
    expect((await remove(id, key)).status).toBe(200);
  });

  it('takes the rows, the files and the account, and nothing of another administration', async () => {
    const [A, B] = [await known('Weg BV'), await known('Blijft BV')];
    await readOnly(A.administrationId, true);
    await readOnlyFor(A.administrationId, 31 * 24);
    const before = await everythingOf(B.administrationId);
    const key = newKey();
    const gone = await remove(A.administrationId, key);
    expect(gone).toEqual({ status: 200, body: { deletedAt: expect.any(String) } });
    expect(await getStorage().listAdministration(A.administrationId)).toEqual([]);
    expect((await asOwner('select 1 from administrations where id = $1', [A.administrationId])).rowCount).toBe(0);
    expect((await asOwner('select 1 from auth.users where id = $1', [A.userId])).rowCount).toBe(0);
    expect(await everythingOf(B.administrationId)).toEqual(before);

    // Again, with the same key and with another one: the same answer. A file that turned up since goes too.
    await getStorage().put(`adm/${A.administrationId}/export/${'a'.repeat(64)}.zip`, new Uint8Array([1]), 'application/zip');
    expect(await remove(A.administrationId, key)).toEqual(gone);
    expect(await getStorage().listAdministration(A.administrationId)).toEqual([]);
    expect(await remove(A.administrationId)).toEqual(gone);
    expect(await status(A.administrationId)).toEqual({ exists: false, startLinkUsed: false, readOnlySince: null, ...gone.body, filesDeletedAt: expect.any(String), version: VERSION });
    expect(await readOnly(A.administrationId, true)).toEqual(refused('deleted', 410));
    // What stays has no name and no address in it.
    const left = await asOwner('select * from management_commands where administration_id = $1', [A.administrationId]);
    expect(left.rows.map((r) => (r as { command: string }).command).sort()).toEqual(['create', 'delete', 'delete', 'read_only_on']);
    expect(Object.keys(left.rows[0]!)).toEqual(['key', 'administration_id', 'command', 'created_at', 'result_at']);
  });

  it('is not undone by a late repeat of the command that made it', async () => {
    const [who, key] = [person(), newKey()];
    const id = (await create(who, key)).body.administrationId as string;
    await readOnly(id, true);
    await readOnlyFor(id, 30 * 24);
    expect((await remove(id)).status).toBe(200);
    expect(await create(who, key)).toEqual(refused('deleted', 410));
    expect((await asOwner('select 1 from invitations where email = $1', [who.email])).rowCount).toBe(0);
  });

  it('is refused when the files are somewhere else', async () => {
    const id = (await known('Verkeerde opslag')).administrationId;
    await readOnly(id, true);
    await readOnlyFor(id, 30 * 24);
    const empty = await mkdtemp(path.join(os.tmpdir(), 'daelder-management-'));
    closers.push(() => rm(empty, { recursive: true, force: true }));
    expect(await remove(id, newKey(), await startLink(new LocalStorage(empty)))).toEqual(refused('storage_mismatch', 409));
    expect(await status(id)).toMatchObject({ exists: true });
  });

  it('that stopped before the files were gone is finished by the same command', async () => {
    const id = (await known('Halverwege BV')).administrationId;
    await readOnly(id, true);
    await readOnlyFor(id, 30 * 24);
    const real = getStorage();
    const stuck: ErasableStorage = {
      put: (k, b, c) => real.put(k, b, c),
      get: (k) => real.get(k),
      listAdministration: (a) => real.listAdministration(a),
      eraseAdministration: async () => { throw Object.assign(new Error(`cannot remove ${id}`), { code: 'EACCES' }); },
    };
    const key = newKey();
    expect(await remove(id, key, await startLink(stuck))).toEqual(refused('files_left', 500));
    expect(JSON.parse(log.at(-1)!)).toMatchObject({ command: 'delete', administrationId: id, result: 'files_left', errorCode: 'EACCES' });
    const half = await status(id);
    expect(half).toMatchObject({ exists: false, deletedAt: expect.any(String), filesDeletedAt: null });
    expect(await remove(id, key)).toEqual({ status: 200, body: { deletedAt: half.deletedAt } });
    expect(await real.listAdministration(id)).toEqual([]);
    expect(await status(id)).toMatchObject({ filesDeletedAt: expect.any(String) });
  });
});

describe('the log', () => {
  it('has a line for every request, without the key, a link or anything about a person', async () => {
    const who = { name: 'Zeldzame Naam', email: `zeldzaam-${randomUUID().slice(0, 8)}@example.test` };
    const [from, key] = [log.length, newKey()];
    const made = await create(who, key);
    const id = made.body.administrationId as string;
    await create({ ...who, email: 'fout' });
    await ask('GET', `/v1/administrations/${id}`);
    await ask('GET', `/${who.email}`);
    await ask('GET', `/v1/administrations/${id}`, { headers: { authorization: 'Bearer verkeerd-geheim' } });
    const lines = log.slice(from).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => [l.command, l.administrationId, l.status, l.result])).toEqual([
      ['create', id, 200, 'ok'], ['create', null, 400, 'invalid_input'], ['status', id, 200, 'ok'], [null, null, 404, 'unknown_command'], [null, null, 401, 'unauthorized'],
    ]);
    const all = log.join('\n');
    for (const secret of [KEY, linkToken(made), who.name, who.email, key, 'verkeerd-geheim', '@example.test']) expect(all).not.toContain(secret);
  });
});

describe('an installation without the link', () => {
  const DATABASE = `${TEST_DATABASE}_management`;
  const ROLE = `${DATABASE}_role`;
  const urls = inDatabase(testRoleUrls(), DATABASE);
  const link = managementUrl(DATABASE, ROLE);
  const asSuperuser = async (sql: string, values: unknown[] = []) => {
    const c = new pg.Client({ connectionString: urls.superuserUrl });
    await c.connect();
    try {
      return await c.query<{ canlogin: boolean }>(sql, values);
    } finally {
      await c.end();
    }
  };
  const clean = async () => {
    await dropDatabase(urls.superuserUrl, DATABASE);
    await asSuperuser(`drop role if exists "${ROLE}"`);
  };
  const role = async () => (await asSuperuser('select rolcanlogin as canlogin from pg_roles where rolname = $1', [ROLE])).rows;
  const inDb = async <T extends pg.QueryResultRow>(sql: string) => {
    const c = new pg.Client({ connectionString: urls.ownerUrl });
    await c.connect();
    try {
      return (await c.query<T>(sql)).rows;
    } finally {
      await c.end();
    }
  };
  let dir: string;
  beforeAll(async () => {
    ensurePgTools();
    dir = await mkdtemp(path.join(os.tmpdir(), 'daelder-management-backup-'));
    await clean();
  });
  afterAll(async () => {
    await clean();
    await rm(dir, { recursive: true, force: true });
  });

  it('gets no role and gives nobody the functions; with it, a backup can be restored where the role does not exist', async () => {
    await bootstrapDatabase(urls);
    await runMigrations(urls.ownerUrl);
    expect(await role()).toEqual([]);
    const grants = `select distinct a.grantee::regrole::text as g from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.pronamespace = 'app'::regnamespace and p.proname ~ '^(management_|set_read_only|delete_administration)' and a.grantee <> p.proowner`;
    expect(await inDb(grants)).toEqual([]);
    const storage = new LocalStorage(path.join(dir, 'storage'));
    const without = await createBackup({ backupUrl: urls.backupUrl, storage, dir, now: new Date('2026-01-01T00:00:00Z') });
    expect(without.manifest).not.toHaveProperty('extraRoles');
    await expect(grantManagement(urls.ownerUrl, link)).rejects.toThrow(/does not exist/);

    await bootstrapDatabase({ ...urls, managementUrl: link });
    await grantManagement(urls.ownerUrl, link);
    expect(await role()).toEqual([{ canlogin: true }]);
    const made = await createBackup({ backupUrl: urls.backupUrl, storage, dir });
    expect(made.manifest.extraRoles).toEqual([ROLE]);
    await clean();
    await restoreBackup({ from: made.path, urls, storage });
    // It is there because the backup mentions it, and nobody can sign in with it.
    expect(await role()).toEqual([{ canlogin: false }]);
    expect(await inDb(grants)).toEqual([{ g: ROLE }]);

    // Turned off, or given another user: the old one has nothing left.
    await revokeManagement(urls.ownerUrl);
    expect(await inDb(grants)).toEqual([]);
    expect(await inDb(`select has_schema_privilege('${ROLE}', 'app', 'USAGE') as ok`)).toEqual([{ ok: false }]);
  }, 90_000);

  it('says what is wrong with a database URL without showing it', async () => {
    const bad = 'postgres://frugalbird_management:geheim/woord@db:5432/x';
    for (const run of [bootstrapDatabase({ ...urls, managementUrl: bad }), grantManagement(urls.ownerUrl, bad)]) {
      const e = await run.then(() => null, (x: unknown) => x as Error);
      expect(e?.message).toContain('not valid');
      expect(inspect(e, { showHidden: true, depth: 5 })).not.toContain('geheim');
    }
  });
});

describe('the script', () => {
  const run = (env: Record<string, string>) => {
    const child = spawn('pnpm', ['exec', 'tsx', 'scripts/management.ts'], { env: { ...process.env, MANAGEMENT_KEY: KEY, DATABASE_MANAGEMENT_URL: managementUrl(), MANAGEMENT_PORT: '0', ...env }, stdio: 'pipe', detached: true });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => (out += d.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
    return { child, exited, out: () => out };
  };

  it('does not start without a good key or under another role', async () => {
    const [short, none, wrong] = [run({ MANAGEMENT_KEY: 'kort' }), run({ MANAGEMENT_KEY: '' }), run({ DATABASE_MANAGEMENT_URL: process.env.DATABASE_APP_URL! })];
    expect(await Promise.all([short.exited, none.exited, wrong.exited])).toEqual([1, 1, 1]);
    expect(short.out()).toContain('at least 32 bytes');
    expect(none.out()).toContain('at least 32 bytes');
    expect(wrong.out()).toContain('more rights');
    const url = run({ DATABASE_MANAGEMENT_URL: 'postgres://frugalbird_management:geheim/woord@db:5432/x' });
    expect(await url.exited).toBe(1);
    expect(url.out()).toContain('not a valid URL');
    expect(url.out()).not.toContain('geheim');
  });

  it('listens on this computer only, answers, and stops', async () => {
    // With nothing of the app in its environment, as docker/daelder.sh starts it.
    const s = run({ DATABASE_APP_URL: '', DATABASE_AUTH_URL: '', DATABASE_OWNER_URL: '', BETTER_AUTH_SECRET: '' });
    await expect.poll(() => s.out(), { timeout: 20_000 }).toContain('listens on 127.0.0.1:');
    const at = `http://127.0.0.1:${/127\.0\.0\.1:(\d+)/.exec(s.out())![1]}`;
    const made = await ask('POST', '/v1/administrations', { at, key: newKey(), body: person() });
    expect(made.status).toBe(200);
    expect((await ask('GET', `/v1/administrations/${made.body.administrationId as string}`, { at })).body.version).toMatch(/^\d+\.\d+\.\d+$/);
    process.kill(-s.child.pid!, 'SIGTERM');
    await s.exited;
  });
});
