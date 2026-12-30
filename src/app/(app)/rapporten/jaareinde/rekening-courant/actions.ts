'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalBps, optionalCents, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { createInterestDraft } from '@/services/belgium/current-account-interest';

export async function createInterestDraftAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await createInterestDraft(ctx, {
      year: Number(text(form, 'year')),
      debitRateBps: optionalBps(form, 'debet', 'Rentevoet debetstand') ?? null,
      creditRateBps: optionalBps(form, 'credit', 'Rentevoet creditstand') ?? null,
      limitCents: optionalCents(form, 'grens', 'Reserves en kapitaal') ?? null,
    });
    return { message: 'Er staat een conceptboeking klaar bij Memoriaal.' };
  });
}
