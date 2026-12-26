'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import type { Ctx } from '@/services/context';
import { createAccrualDraft, deleteAccrualDraft, postAccrual, reverseAccrual } from '@/services/belgium/accruals';
import { ServiceError } from '@/services/context';

type Result = Promise<ActionResult<FormOutcome>>;

export async function createAccrualAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const direction = text(form, 'direction');
    if (direction !== 'next' && direction !== 'previous') throw new ServiceError('validation', 'Kies bij welk jaar het deel hoort.');
    const [from, to] = [optional(form, 'from'), optional(form, 'to')];
    if ((from === undefined) !== (to === undefined)) throw new ServiceError('validation', 'Vul het begin en het einde van de periode in.');
    const a = await createAccrualDraft(ctx, {
      journalEntryId: text(form, 'entry'),
      direction,
      ledgerAccountId: optional(form, 'account'),
      amountCents: optionalCents(form, 'amount', 'Bedrag'),
      period: from && to ? { from, to } : undefined,
    });
    return { href: `/rapporten/jaareinde/overlopend?jaar=${a.year}` };
  });
}

const byId = (ctx: Ctx, act: (ctx: Ctx, input: { id: string }) => Promise<unknown>, message: string, form: FormData): Result =>
  runAction(async () => {
    await act(ctx, { id: text(form, 'id') });
    return { message };
  });

export async function postAccrualAction(form: FormData): Result {
  return byId(await requireActionCtx(), postAccrual, 'Beide boekingen zijn definitief.', form);
}
export async function reverseAccrualAction(form: FormData): Result {
  return byId(await requireActionCtx(), reverseAccrual, 'Beide boekingen zijn tegengeboekt.', form);
}
export async function deleteAccrualAction(form: FormData): Result {
  return byId(await requireActionCtx(), deleteAccrualDraft, 'Het concept is verwijderd.', form);
}
