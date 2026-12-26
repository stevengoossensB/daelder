'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { startDocumentReview } from '@/services/belgium/document-review';

export async function startReviewAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const r = await startDocumentReview(ctx, { year: Number(text(form, 'year')), sampleSize: Number(text(form, 'sampleSize')) });
    const items = r.reviews[0]!.items;
    const count = (status: string) => items.filter((i) => i.status === status).length;
    return { message: `${items.length} stuk(ken) opnieuw gelezen: ${count('ok')} in orde, ${count('doubt')} met twijfel, ${count('unreadable')} niet gelezen.` };
  });
}
