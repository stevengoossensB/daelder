'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { closeVatPeriod, setVatPeriodFiledOn } from '@/services/belgium/closing';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, setVatReturnFiledOn } from '@/services/closing';
import { ServiceError } from '@/services/context';
import { type CorrectionChoice, type QuarterRef, quarterSchema } from '@/services/vat-corrections';
import { closeVatSupplement } from '@/services/vat-supplement';
import type { QuarterFigures } from './return-figures';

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

/** The return as closing with these choices would file it (B251). Changes nothing. */
export async function previewQuarterAction(year: number, quarter: number, corrections: CorrectionChoice[]): Promise<ActionResult<QuarterFigures>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const { vatReturn, payableCents, roundingCents, parts } = await getVatQuarter(ctx, { year, quarter, corrections });
    return { vatReturn, payableCents, roundingCents, parts };
  });
}

const undecidedDetails = z.object({ correctionChoices: z.array(quarterSchema) });

/** `undecided`: refused because these quarters still need a choice (B251). */
export async function closeQuarterAction(year: number, quarter: number, filedOn: string | null, corrections: CorrectionChoice[]): Promise<ActionResult<void> & { undecided?: QuarterRef[] }> {
  const ctx = await requireActionCtx();
  let undecided: QuarterRef[] | undefined;
  const r = await runAction(async () => {
    try {
      await closeVatQuarter(ctx, { year, quarter, filedOn: filedOn || null, corrections });
    } catch (e) {
      if (e instanceof ServiceError) undecided = undecidedDetails.safeParse(e.details).data?.correctionChoices;
      throw e;
    }
  });
  if (r.ok) refresh();
  return { ...r, undecided };
}

export async function closeSupplementAction(year: number, quarter: number): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await closeVatSupplement(ctx, { year, quarter });
  });
  if (r.ok) refresh();
  return r;
}

/** `distribution`: only in a vof or maatschap, the result per partner. */
export async function closeYearAction(year: number, distribution?: { partnerId: string; amountCents: number }[]): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await closeFiscalYear(ctx, { year, ...(distribution ? { distribution } : {}) });
  });
  if (r.ok) refresh();
  return r;
}

/** Of a return or a supplement. */
export async function setFiledOnAction(vatReturnId: string, filedOn: string): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await setVatReturnFiledOn(ctx, { vatReturnId, filedOn });
  });
  if (r.ok) refresh();
  return r;
}

export async function closeVatPeriodAction(p: PeriodRef, filedOn: string | null): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await closeVatPeriod(ctx, { year: p.year, ...(p.kind === 'month' ? { month: p.number } : { quarter: p.number }), filedOn: filedOn || null });
  });
  if (r.ok) refresh();
  return r;
}

export async function setPeriodFiledOnAction(vatReturnId: string, filedOn: string): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    await setVatPeriodFiledOn(ctx, { vatReturnId, filedOn });
  });
  if (r.ok) refresh();
  return r;
}
