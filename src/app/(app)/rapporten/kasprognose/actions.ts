'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalInteger, required, requiredCents, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { deleteExpectedPayment, saveExpectedPayment } from '@/services/cash-forecast';

type Result = Promise<ActionResult<FormOutcome>>;

export async function saveExpectedAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const cents = Math.abs(requiredCents(form, 'amount', 'Bedrag'));
    const id = optional(form, 'id');
    await saveExpectedPayment(ctx, {
      id,
      description: required(form, 'description', 'Vul een omschrijving in.'),
      amountCents: text(form, 'direction') === 'in' ? cents : 0 - cents,
      firstOn: required(form, 'firstOn', 'Vul de datum in.'),
      intervalMonths: optionalInteger(form, 'interval', 'Om de hoeveel maanden') ?? null,
      endOn: optional(form, 'endOn') ?? null,
    });
    return id ? { href: '/rapporten/kasprognose' } : { message: 'Het bedrag is toegevoegd.' };
  });
}

export async function deleteExpectedAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await deleteExpectedPayment(ctx, { id: text(form, 'id') });
    return {};
  });
}
