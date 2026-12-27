import { ownerDb } from '../../src/db/admin';
import { type ReadOnlyChange, setReadOnly } from '../../src/services/read-only';
import { ownerUrl } from './db';

/** As scripts/read-only.ts does it. */
export async function switchReadOnly(administrationId: string, on: boolean): Promise<ReadOnlyChange> {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await setReadOnly(db, administrationId, on);
  } finally {
    await close();
  }
}
