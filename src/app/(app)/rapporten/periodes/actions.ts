'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireSessionCtx } from '@/lib/session';
import { closeVatPeriod, setVatPeriodFiledOn } from '@/services/belgium/closing';
import { closeFiscalYear, closeVatQuarter, setVatReturnFiledOn } from '@/services/closing';

/** A Belgian VAT period. */
export interface PeriodRef {
  kind: 'month' | 'quarter';
  year: number;
  number: number;
}

function refresh() {
  revalidatePath('/rapporten', 'layout');
  revalidatePath('/');
}

export async function closeQuarterAction(year: number, quarter: number, filedOn: string | null): Promise<ActionResult<void>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    await closeVatQuarter(ctx, { year, quarter, filedOn: filedOn || null });
  });
  if (r.ok) refresh();
  return r;
}

export async function closeYearAction(year: number): Promise<ActionResult<void>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    await closeFiscalYear(ctx, { year });
  });
  if (r.ok) refresh();
  return r;
}

export async function setFiledOnAction(vatReturnId: string, filedOn: string): Promise<ActionResult<void>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    await setVatReturnFiledOn(ctx, { vatReturnId, filedOn });
  });
  if (r.ok) refresh();
  return r;
}

export async function closeVatPeriodAction(p: PeriodRef, filedOn: string | null): Promise<ActionResult<void>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    await closeVatPeriod(ctx, { year: p.year, ...(p.kind === 'month' ? { month: p.number } : { quarter: p.number }), filedOn: filedOn || null });
  });
  if (r.ok) refresh();
  return r;
}

export async function setPeriodFiledOnAction(vatReturnId: string, filedOn: string): Promise<ActionResult<void>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    await setVatPeriodFiledOn(ctx, { vatReturnId, filedOn });
  });
  if (r.ok) refresh();
  return r;
}
