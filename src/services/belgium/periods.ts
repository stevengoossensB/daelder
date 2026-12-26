import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { type VatPeriod, vatPeriodOf, vatPeriodsWithClosed } from '@/core/belgium/periods';
import { administrations, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, notFound } from '../context';

/** The VAT periods of a year: closed ones as they were filed, the rest by the current setting. */
export async function loadVatPeriods(tx: Tx, ctx: Ctx, y: number): Promise<VatPeriod[]> {
  const [adm] = await tx.select({ kind: administrations.vatPeriod }).from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (!adm) throw notFound('Administratie');
  const closed = await tx
    .select({ start: vatReturns.periodStart, end: vatReturns.periodEnd })
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, ctx.administrationId), isNull(vatReturns.reopenedAt), gte(vatReturns.periodStart, `${y}-01-01`), lte(vatReturns.periodStart, `${y}-12-31`)));
  return vatPeriodsWithClosed(y, adm.kind === 'month' ? 'month' : 'quarter', closed);
}

/** The VAT period that holds `date`: as it was closed, else by the current setting. */
export async function vatPeriodOn(tx: Tx, ctx: Ctx, date: string): Promise<VatPeriod> {
  return (await loadVatPeriods(tx, ctx, Number(date.slice(0, 4)))).find((p) => p.start <= date && date <= p.end) ?? vatPeriodOf(date, 'month');
}
