'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { required, requiredCents, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { saveTaxAdvice } from '@/services/belgium/tax-advice';
import { ServiceError } from '@/services/context';

export async function saveAdviceAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const recommendations = form.getAll('row').flatMap((row) => {
      const field = (name: string) => `${name}.${String(row)}`;
      // A recommendation without any text is an empty row.
      if (['title', 'text', 'legalBasis', 'amount', 'deadline'].every((name) => !text(form, field(name)))) return [];
      const title = required(form, field('title'), 'Geef elke aanbeveling een titel.');
      return [{
        title,
        text: required(form, field('text'), `${title}: vul de uitleg in.`),
        legalBasis: required(form, field('legalBasis'), `${title}: vul de wettelijke basis in.`),
        amountCents: requiredCents(form, field('amount'), title),
        deadline: required(form, field('deadline'), `${title}: vul een uiterste datum in.`),
      }];
    });
    if (recommendations.length === 0) throw new ServiceError('validation', 'Vul minstens één aanbeveling in.');
    await saveTaxAdvice(ctx, { year: Number(text(form, 'year')), summary: required(form, 'summary', 'Vul een samenvatting in.'), assumptions: text(form, 'assumptions'), recommendations });
    return { message: 'Bewaard als nieuwe versie.' };
  });
}
