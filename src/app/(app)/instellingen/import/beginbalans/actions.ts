'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { type OpeningBalanceInput, type OpeningBalancePreview, type OpeningBalanceResult, confirmOpeningBalance, previewOpeningBalance } from '@/services/opening-balance';

export async function checkOpeningBalance(input: OpeningBalanceInput): Promise<ActionResult<OpeningBalancePreview>> {
  const ctx = await requireActionCtx();
  return runAction(() => previewOpeningBalance(ctx, input));
}

export async function bookOpeningBalance(input: OpeningBalanceInput & { idempotencyKey: string }): Promise<ActionResult<OpeningBalanceResult>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => confirmOpeningBalance(ctx, input));
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
