import { and, desc, eq, isNull } from 'drizzle-orm';
import { today } from '@/core/today';
import { quarterOf } from '@/core/vat-closing';
import { isCorrectable } from '@/core/vat-correction';
import { vatReturns } from '@/db/schema/public';
import type { Ctx } from './context';
import { read } from './run';
import { type QuarterRef, quarterRef, takesCorrections } from './vat-corrections';

/** The quarters that a booking can correct (B250), newest first: with a return closed in the app, up to five years after their year. */
export function listCorrectableQuarters(ctx: Ctx): Promise<QuarterRef[]> {
  return read(ctx, async (tx) => {
    if (!(await takesCorrections(tx, ctx.administrationId))) return [];
    const rows = await tx
      .select({ start: vatReturns.periodStart, end: vatReturns.periodEnd })
      .from(vatReturns)
      .where(and(eq(vatReturns.administrationId, ctx.administrationId), eq(vatReturns.kind, 'return'), isNull(vatReturns.reopenedAt)))
      .orderBy(desc(vatReturns.periodStart));
    return rows.filter((r) => isCorrectable(r.end, today())).map((r) => quarterRef(quarterOf(r.start)));
  });
}
