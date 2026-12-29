import { sql } from 'drizzle-orm';
import { withUser } from '@/db/tenant';
import { type Ctx, ServiceError, newRequestId } from '../context';
import { fetchPeppolInbox } from './peppol-receive';
import { refreshPeppolDeliveries } from './peppol-send';
import { peppolConnection } from './peppol-settings';

/**
 * The hourly round (docs/beslissingen-belgie.md BE67): fetches what came in and asks what became of what went out. The
 * app has no address that a provider could call, so it asks. Each administration is done under the rights of the owner
 * who set up its provider; when that person has no access any more, nothing happens there.
 */

const EVERY_MS = 60 * 60_000;
const FIRST_AFTER_MS = 60_000;

export async function runPeppolRound(): Promise<void> {
  const { rows } = await withUser('', (tx) => tx.execute<{ administration_id: string; user_id: string }>(sql`select administration_id, user_id from app.peppol_administrations()`));
  for (const r of rows) {
    const ctx: Ctx = { administrationId: r.administration_id, userId: r.user_id, source: 'system', requestId: newRequestId() };
    for (const step of [receiveIfOn, refreshPeppolDeliveries]) {
      try {
        await step(ctx);
      } catch (e) {
        // No names or numbers in the log. The settings page shows what went wrong with receiving.
        console.warn(`Peppol round: ${step.name} failed for administration ${r.administration_id} (${e instanceof ServiceError ? e.code : 'error'})`);
      }
    }
  }
}

async function receiveIfOn(ctx: Ctx): Promise<void> {
  if ((await peppolConnection(ctx)).receive) await fetchPeppolInbox(ctx);
}

const g = globalThis as unknown as { __daelderPeppolRound?: true };

/** Starts the clock, once per process. It never keeps the process alive. */
export function startPeppolRounds(): void {
  if (g.__daelderPeppolRound) return;
  g.__daelderPeppolRound = true;
  const run = () => void runPeppolRound().catch(() => console.warn('Peppol round failed'));
  setTimeout(() => {
    run();
    setInterval(run, EVERY_MS).unref();
  }, FIRST_AFTER_MS).unref();
}
