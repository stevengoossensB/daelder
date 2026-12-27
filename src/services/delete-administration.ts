import { eq, sql } from 'drizzle-orm';
import type { ownerDb } from '@/db/admin';
import { administrations, deletedAdministrations, readOnlyAdministrations } from '@/db/schema/public';
import type { ErasableStorage } from '@/lib/storage';
import { notFound } from './context';
import { setReadOnly } from './read-only';

/**
 * Deleting a whole administration, for good (SPEC.md point 16). Runs under the owner role from
 * scripts/delete-administration.ts; the management link (management.ts) has a function of its own for the rows.
 * Neither the UI nor MCP offers it. Never imported by the app runtime.
 *
 * The rows go first, in one transaction, and the files after it. The other way round, a failure would leave an
 * administration without its documents. When it stops in between, running it again removes the files that are left.
 */

type OwnerDb = ReturnType<typeof ownerDb>['db'];

export interface DeletionPreview {
  name: string;
  readOnlySince: Date | null;
  journalEntries: number;
  salesInvoices: number;
  purchaseDocuments: number;
  /** Documents the database knows, and files the storage has. Fewer files points at the wrong storage. */
  documents: number;
  files: number;
  members: number;
  /** Accounts that go too, because they belong to nothing else. */
  removedUsers: number;
}

export interface Deletion {
  deletedAt: Date;
  /** Null when the rows were gone already, and only files were left to remove. */
  removedUsers: number | null;
  removedFiles: number;
}

/** What would go. Null when the administration is gone already. Also shows that the storage can be reached. */
export async function previewDeletion(db: OwnerDb, storage: ErasableStorage, administrationId: string): Promise<DeletionPreview | null> {
  const count = (table: string) => sql`(select count(*)::int from ${sql.identifier(table)} where administration_id = ${administrationId})`;
  const [row] = await db
    .select({
      name: administrations.name,
      readOnlySince: readOnlyAdministrations.since,
      journalEntries: sql<number>`${count('journal_entries')}`,
      salesInvoices: sql<number>`${count('sales_invoices')}`,
      purchaseDocuments: sql<number>`${count('purchase_documents')}`,
      documents: sql<number>`${count('documents')}`,
      members: sql<number>`${count('memberships')}`,
      removedUsers: sql<number>`(select count(*)::int from app.users_only_in(${administrationId}::uuid))`,
    })
    .from(administrations)
    .leftJoin(readOnlyAdministrations, eq(readOnlyAdministrations.administrationId, administrations.id))
    .where(eq(administrations.id, administrationId));
  if (row) return { ...row, files: (await storage.listAdministration(administrationId)).length };
  await deletedAt(db, administrationId);
  return null;
}

async function deletedAt(db: OwnerDb, administrationId: string): Promise<Date> {
  const [row] = await db.select({ at: deletedAdministrations.deletedAt }).from(deletedAdministrations).where(eq(deletedAdministrations.administrationId, administrationId));
  if (!row) throw notFound('Administratie');
  return row.at;
}

export async function deleteAdministration(db: OwnerDb, storage: ErasableStorage, administrationId: string, pauseMs = 1000): Promise<Deletion> {
  const [exists] = await db.select({ id: administrations.id }).from(administrations).where(eq(administrations.id, administrationId));
  let removedUsers: number | null = null;
  if (exists) {
    // In a transaction of its own: it waits for what is busy, and from here on the app writes nothing more.
    await setReadOnly(db, administrationId, true);
    const r = await db.execute<{ removed_users: number }>(sql`select removed_users from app.delete_administration(${administrationId}::uuid)`);
    removedUsers = r.rows[0]!.removed_users;
  }
  const at = await deletedAt(db, administrationId);
  const markDone = async () =>
    void (await db.update(deletedAdministrations).set({ filesDeletedAt: sql`now()` }).where(eq(deletedAdministrations.administrationId, administrationId)));
  return { deletedAt: at, removedUsers, removedFiles: await eraseFiles(storage, administrationId, markDone, pauseMs) };
}

/** A request that was busy may still store a file whose row is refused, so this looks again after a moment. */
export async function eraseFiles(storage: ErasableStorage, administrationId: string, markDone: () => Promise<void>, pauseMs = 1000): Promise<number> {
  let removed = 0;
  for (let round = 0; round < 5; round++) {
    const found = (await storage.listAdministration(administrationId)).length;
    if (found > 0) await storage.eraseAdministration(administrationId);
    removed += found;
    await new Promise((r) => setTimeout(r, pauseMs));
    if ((await storage.listAdministration(administrationId)).length > 0) continue;
    await markDone();
    return removed;
  }
  throw new Error('There are still files in the document storage after removing them five times');
}

/** Administrations whose rows are gone while their files may still be there. */
export async function listUnfinishedDeletions(db: OwnerDb): Promise<{ id: string; deletedAt: Date }[]> {
  return db
    .select({ id: deletedAdministrations.administrationId, deletedAt: deletedAdministrations.deletedAt })
    .from(deletedAdministrations)
    .where(sql`${deletedAdministrations.filesDeletedAt} is null`)
    .orderBy(deletedAdministrations.deletedAt);
}
