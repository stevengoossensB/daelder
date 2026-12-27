import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { appPool } from './pools';
import * as schema from './schema/public';
import { withPlace } from './turns';
import { type MembershipRole } from '@/services/permissions';
import { type Tx } from './types';


export class NoMembershipError extends Error {
  constructor() {
    super('Geen toegang tot deze administratie.');
  }
}

export class UnsafeDatabaseRoleError extends Error {}

let roleCheck: Promise<void> | undefined;

/**
 * Refuses to run when the app role is a superuser, has BYPASSRLS or owns a table (PLAN.md 4.1).
 */
export async function assertSafeAppRole(client: Pick<import('pg').Pool, 'query'> = appPool()): Promise<void> {
  const r = await client.query<{ rolsuper: boolean; rolbypassrls: boolean; owned: number }>(`
    select r.rolsuper, r.rolbypassrls,
           (select count(*)::int from pg_class c where c.relowner = r.oid and c.relkind in ('r', 'p', 'v', 'm')) as owned
      from pg_roles r where r.rolname = current_user`);
  const row = r.rows[0];
  if (!row) throw new UnsafeDatabaseRoleError('Cannot read the app role');
  if (row.rolsuper || row.rolbypassrls || row.owned > 0) {
    throw new UnsafeDatabaseRoleError('The app database role must not be superuser, have BYPASSRLS or own tables.');
  }
}

function ensureSafeRole(): Promise<void> {
  roleCheck ??= assertSafeAppRole().catch((e: unknown) => {
    roleCheck = undefined;
    throw e;
  });
  return roleCheck;
}

function db() {
  return drizzle(appPool(), { schema });
}

/**
 * The only way to the app pool: a transaction with the active administration and user set, after
 * checking the membership. Services receive only this `tx`.
 */
export async function withAdministration<T>(
  ctx: { userId: string; administrationId: string },
  fn: (tx: Tx, membership: { role: MembershipRole; readOnlySince: string | null }) => Promise<T>,
): Promise<T> {
  await ensureSafeRole();
  if (!/^[0-9a-f-]{36}$/i.test(ctx.administrationId)) throw new NoMembershipError();
  return withPlace(ctx, () =>
    db().transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.user_id', ${ctx.userId}, true), set_config('app.administration_id', ${ctx.administrationId}, true)`,
      );
      const m = await tx.execute<{ role: MembershipRole; readOnlySince: string | null }>(
        sql`select m.role, to_char(r.since at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "readOnlySince"
              from memberships m left join read_only_administrations r on r.administration_id = m.administration_id
             where m.administration_id = app.current_administration_id() and m.user_id = app.current_user_id()`,
      );
      const membership = m.rows[0];
      if (!membership) throw new NoMembershipError();
      return fn(tx, membership);
    }),
  );
}

/** A transaction with only the user set: for listing the user's own administrations. */
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  await ensureSafeRole();
  return withPlace({ userId }, () =>
    db().transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
      return fn(tx);
    }),
  );
}
