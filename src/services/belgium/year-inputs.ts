import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { yearInputs } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx } from '../context';

/** What the user filled in for one year and one filing (BE34). The caller checks the shape. */
export async function loadYearInput<T>(tx: Tx, ctx: Ctx, kind: string, year: number): Promise<T | null> {
  const [row] = await tx.select({ data: yearInputs.data }).from(yearInputs).where(and(eq(yearInputs.administrationId, ctx.administrationId), eq(yearInputs.kind, kind), eq(yearInputs.fiscalYear, year)));
  return row ? (row.data as T) : null;
}

/** The most recent earlier year, to start from. */
export async function loadEarlierYearInput<T>(tx: Tx, ctx: Ctx, kind: string, year: number): Promise<T | null> {
  const [row] = await tx
    .select({ data: yearInputs.data })
    .from(yearInputs)
    .where(and(eq(yearInputs.administrationId, ctx.administrationId), eq(yearInputs.kind, kind), lt(yearInputs.fiscalYear, year)))
    .orderBy(desc(yearInputs.fiscalYear))
    .limit(1);
  return row ? (row.data as T) : null;
}

export async function saveYearInput(tx: Tx, ctx: Ctx, kind: string, year: number, data: object): Promise<string> {
  const [row] = await tx
    .insert(yearInputs)
    .values({ administrationId: ctx.administrationId, fiscalYear: year, kind, data, updatedByUserId: ctx.userId })
    .onConflictDoUpdate({ target: [yearInputs.administrationId, yearInputs.fiscalYear, yearInputs.kind], set: { data, updatedByUserId: ctx.userId, updatedAt: sql`now()` } })
    .returning({ id: yearInputs.id });
  return row!.id;
}
