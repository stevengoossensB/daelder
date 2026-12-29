'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { required, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { explainVatFinding, withdrawVatExplanation } from '@/services/vat-check';

export async function explainVatAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await explainVatFinding(ctx, { year: Number(text(form, 'year')), key: text(form, 'key'), fingerprint: text(form, 'fingerprint'), reason: required(form, 'reason', 'Vul in waarom het klopt.') });
    return {};
  });
}

export async function withdrawVatAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await withdrawVatExplanation(ctx, { year: Number(text(form, 'year')), key: text(form, 'key') });
    return {};
  });
}
