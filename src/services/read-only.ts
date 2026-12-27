import { DrizzleQueryError, eq, sql } from 'drizzle-orm';
import type { ownerDb } from '@/db/admin';
import { administrations, readOnlyAdministrations } from '@/db/schema/public';
import { notFound } from './context';

/**
 * Putting a whole administration on read-only and back (SPEC.md point 14). Runs under the owner role from
 * scripts/read-only.ts: the app role has no right to do this, and neither the UI nor MCP offers it.
 * Never imported by the app runtime.
 */

type OwnerDb = ReturnType<typeof ownerDb>['db'];

export interface ReadOnlyChange {
  name: string;
  /** Since when it is read-only; null when it no longer is. */
  since: Date | null;
  /** False when it already was as asked: nothing is written then, and `since` stays what it was. */
  changed: boolean;
}

/** app.set_read_only (0025_management.sql) does it, also for the management link. */
export async function setReadOnly(db: OwnerDb, administrationId: string, on: boolean): Promise<ReadOnlyChange> {
  try {
    const r = await db.execute<{ name: string; since: string | Date | null; changed: boolean }>(sql`select name, since, changed from app.set_read_only(${administrationId}::uuid, ${on})`);
    const { name, since, changed } = r.rows[0]!;
    return { name, since: since === null ? null : new Date(since), changed };
  } catch (e) {
    const cause = e instanceof DrizzleQueryError ? e.cause : e;
    if ((cause as { code?: string } | undefined)?.code === 'P0002') throw notFound('Administratie');
    throw e;
  }
}

export interface AdministrationState {
  id: string;
  name: string;
  since: Date | null;
}

export async function listAdministrationStates(db: OwnerDb): Promise<AdministrationState[]> {
  return db
    .select({ id: administrations.id, name: administrations.name, since: readOnlyAdministrations.since })
    .from(administrations)
    .leftJoin(readOnlyAdministrations, eq(readOnlyAdministrations.administrationId, administrations.id))
    .orderBy(administrations.name, administrations.id);
}
