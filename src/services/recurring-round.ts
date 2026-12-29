import { sql } from 'drizzle-orm';
import { today } from '@/core/today';
import { withUser } from '@/db/tenant';
import { type Ctx, ServiceError, newRequestId } from './context';
import { prepareRecurringInvoices } from './recurring-invoices';

/** The hourly look for recurring invoices whose date has come (docs/beslissingen-belgie.md BE74), under the rights of an owner. */

const EVERY_MS = 60 * 60_000;
/** Soon after a start: the computer may have been off on the day itself. */
const FIRST_AFTER_MS = 60_000;

export async function runRecurringRound(): Promise<void> {
  const { rows } = await withUser('', (tx) => tx.execute<{ administration_id: string; user_id: string }>(sql`select administration_id, user_id from app.recurring_administrations(${today()}::date)`));
  for (const r of rows) {
    const ctx: Ctx = { administrationId: r.administration_id, userId: r.user_id, source: 'system', requestId: newRequestId() };
    try {
      await prepareRecurringInvoices(ctx);
    } catch (e) {
      console.warn(`Recurring invoices failed for administration ${r.administration_id} (${e instanceof ServiceError ? e.code : 'error'})`);
    }
  }
}

const g = globalThis as unknown as { __daelderRecurringRound?: true };

/** Starts the clock, once per process. It never keeps the process alive. */
export function startRecurringRounds(): void {
  if (g.__daelderRecurringRound) return;
  g.__daelderRecurringRound = true;
  const run = () => void runRecurringRound().catch(() => console.warn('Recurring invoices failed'));
  setTimeout(() => {
    run();
    setInterval(run, EVERY_MS).unref();
  }, FIRST_AFTER_MS).unref();
}
