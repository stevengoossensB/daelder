'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireSessionCtx } from '@/lib/session';
import { closeFiscalYear, closeVatPeriod, setVatReturnFiledOn } from '@/services/closing';

export interface PeriodRef {
  kind: 'month' | 'quarter';
  year: number;
  number: number;
}

function refresh() {
  revalidatePath('/rapporten', 'layout');
  revalidatePath('/');
}

export async function closeVatPeriodAction(p: PeriodRef, filedOn: string | null): Promise<ActionResult<void>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    await closeVatPeriod(ctx, { year: p.year, ...(p.kind === 'month' ? { month: p.number } : { quarter: p.number }), filedOn: filedOn || null });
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
