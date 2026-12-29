import { sql } from 'drizzle-orm';
import { withUser } from '@/db/tenant';
import { type Ctx, ServiceError, newRequestId } from './context';
import { collectPurchaseMail } from './mail-collect';

/**
 * The hourly look in the mailboxes with purchase invoices (docs/beslissingen-belgie.md BE72). Each administration is done under
 * the rights of the owner who saved the settings; when that person has no access any more, nothing happens there.
 */

const EVERY_MS = 60 * 60_000;
/** Not together with the round of Peppol. */
const FIRST_AFTER_MS = 5 * 60_000;

export async function runMailRound(): Promise<void> {
  const { rows } = await withUser('', (tx) => tx.execute<{ administration_id: string; user_id: string }>(sql`select administration_id, user_id from app.mail_administrations()`));
  for (const r of rows) {
    const ctx: Ctx = { administrationId: r.administration_id, userId: r.user_id, source: 'system', requestId: newRequestId() };
    try {
      await collectPurchaseMail(ctx);
    } catch (e) {
      // No names or addresses in the log. The settings page shows what went wrong.
      console.warn(`Mail round failed for administration ${r.administration_id} (${e instanceof ServiceError ? e.code : 'error'})`);
    }
  }
}

const g = globalThis as unknown as { __daelderMailRound?: true };

/** Starts the clock, once per process. It never keeps the process alive. */
export function startMailRounds(): void {
  if (g.__daelderMailRound) return;
  g.__daelderMailRound = true;
  const run = () => void runMailRound().catch(() => console.warn('Mail round failed'));
  setTimeout(() => {
    run();
    setInterval(run, EVERY_MS).unref();
  }, FIRST_AFTER_MS).unref();
}
