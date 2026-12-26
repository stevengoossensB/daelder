'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { required, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { explainFinding, withdrawExplanation } from '@/services/year-check';

export async function explainAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await explainFinding(ctx, { year: Number(text(form, 'year')), key: text(form, 'key'), fingerprint: text(form, 'fingerprint'), reason: required(form, 'reason', 'Vul in waarom het klopt.') });
    return {};
  });
}

export async function withdrawAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await withdrawExplanation(ctx, { year: Number(text(form, 'year')), key: text(form, 'key') });
    return {};
  });
}
