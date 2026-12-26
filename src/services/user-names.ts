import { inArray } from 'drizzle-orm';
import { users } from '@/db/schema/auth';
import { type Tx } from '@/db/types';

/** The names behind user ids, also of people who no longer have access. */
export async function userNames(tx: Tx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted));
  return new Map(rows.map((u) => [u.id, u.name]));
}
