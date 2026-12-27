import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { ownerDb } from '../../src/db/admin';
import { createAdministration } from '../../src/db/seed';
import { type Ctx } from '../../src/services/context';

export function ownerUrl(): string {
  return process.env.DATABASE_OWNER_URL ?? '';
}

/** Runs a raw query as the owner role (BYPASSRLS): only for test setup and assertions. */
export async function asOwner<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<pg.QueryResult<T>> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    return await c.query<T>(text, values);
  } finally {
    await c.end();
  }
}

export async function createUser(name = 'Test'): Promise<string> {
  const id = `user_${randomUUID()}`;
  await asOwner(`insert into auth.users (id, name, email, email_verified, created_at, updated_at) values ($1, $2, $3, true, now(), now())`, [id, name, `${id}@example.test`]);
  return id;
}

/** A fresh administration with the standard schema and the given user as owner. Dutch, unless the options say otherwise. */
export async function createTenant(name: string, role: 'owner' | 'viewer' = 'owner', options: Pick<Parameters<typeof createAdministration>[1], 'country' | 'legalForm' | 'vatPeriod'> = {}): Promise<{ userId: string; administrationId: string; ctx: Ctx }> {
  const userId = await createUser(name);
  const { db, close } = ownerDb(ownerUrl());
  try {
    const administrationId = await db.transaction((tx) => createAdministration(tx, { ...options, name }));
    await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, $3)`, [administrationId, userId, role]);
    return { userId, administrationId, ctx: { userId, administrationId, source: 'ui', requestId: randomUUID() } };
  } finally {
    await close();
  }
}

/**
 * Forgets the stored PDF of every invoice, as if nobody opened one yet. In one transaction: other test files use the
 * same database, and would otherwise see the table without its triggers for a moment.
 */
export async function forgetInvoicePdfs(administrationId: string): Promise<void> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    await c.query('begin');
    await c.query('alter table documents disable trigger user');
    await c.query(`delete from documents where administration_id = $1 and kind = 'sales_pdf'`, [administrationId]);
    await c.query('alter table documents enable trigger user');
    await c.query('commit');
  } finally {
    await c.end();
  }
}

/** A raw connection as the app role, for database-level tests. */
export async function appClient(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_APP_URL });
  await c.connect();
  return c;
}

/** Runs `fn` in a transaction as the app role with the given context; returns the error at commit, if any. */
export async function inAppTransaction(
  context: { userId?: string; administrationId?: string },
  fn: (c: pg.Client) => Promise<void>,
): Promise<Error | undefined> {
  const c = await appClient();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [context.userId ?? '', context.administrationId ?? '']);
    try {
      await fn(c);
      await c.query('commit');
      return undefined;
    } catch (e) {
      await c.query('rollback').catch(() => undefined);
      return e as Error;
    }
  } finally {
    await c.end();
  }
}

export async function accountId(administrationId: string, code: string): Promise<string> {
  const r = await asOwner<{ id: string }>('select id from ledger_accounts where administration_id = $1 and code = $2', [administrationId, code]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error(`no account ${code}`);
  return id;
}

export async function vatCodeId(administrationId: string, code: string): Promise<string> {
  const r = await asOwner<{ id: string }>('select id from vat_codes where administration_id = $1 and code = $2', [administrationId, code]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error(`no vat code ${code}`);
  return id;
}
