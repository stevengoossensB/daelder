'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, required, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { addListedState, confirmPayeeCountry, removeListedState } from '@/services/belgium/listed-states';

type Result = Promise<ActionResult<FormOutcome>>;

export async function confirmCountryAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await confirmPayeeCountry(ctx, { year: Number(text(form, 'year')), key: text(form, 'key'), country: required(form, 'country', 'Vul het land in.').toUpperCase(), nature: text(form, 'nature'), address: text(form, 'address') });
    return { message: 'Bevestigd.' };
  });
}

export async function addCountryAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await addListedState(ctx, {
      year: Number(text(form, 'year')),
      country: required(form, 'country', 'Vul het land in.').toUpperCase(),
      from: optional(form, 'from') ?? undefined,
      until: optional(form, 'until') ?? undefined,
      source: required(form, 'source', 'Zeg op welke lijst het land staat.'),
    });
    return { message: 'Toegevoegd.' };
  });
}

export async function removeCountryAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await removeListedState(ctx, { year: Number(text(form, 'year')), country: text(form, 'country') });
    return { message: 'Weggehaald.' };
  });
}
