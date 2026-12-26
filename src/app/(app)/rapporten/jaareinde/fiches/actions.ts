'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, required, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { deleteFeeIdentity, saveFeeDecision, saveFeeIdentity, setFeeAccounts } from '@/services/belgium/fee-slips';

type Result = Promise<ActionResult<FormOutcome>>;

export async function saveDecisionAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await saveFeeDecision(ctx, {
      year: Number(text(form, 'year')),
      contactId: text(form, 'contactId'),
      slip: text(form, 'slip') as 'auto',
      box: text(form, 'box') as 'fee',
      benefitCents: optionalCents(form, 'benefit', 'Voordelen van alle aard') ?? 0,
      expenseCents: optionalCents(form, 'expense', 'Terugbetaalde kosten') ?? 0,
      reason: text(form, 'reason'),
    });
    return { message: 'Bevestigd.' };
  });
}

export async function saveIdentityAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await saveFeeIdentity(ctx, {
      contactId: text(form, 'contactId'),
      kind: text(form, 'kind') as 'individual',
      name: required(form, 'name', 'Vul de naam in.'),
      firstName: text(form, 'firstName'),
      street: text(form, 'street'),
      number: text(form, 'number'),
      box: text(form, 'box'),
      postalCode: text(form, 'postalCode'),
      city: text(form, 'city'),
      country: text(form, 'country').toUpperCase() || 'BE',
      enterpriseNumber: optional(form, 'enterpriseNumber') ?? null,
      nationalNumber: optional(form, 'nationalNumber') ?? null,
    });
    return { message: 'Bewaard.' };
  });
}

export async function deleteIdentityAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await deleteFeeIdentity(ctx, { contactId: text(form, 'contactId') });
    return { message: 'De persoonsgegevens zijn verwijderd.' };
  });
}

export async function setAccountsAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await setFeeAccounts(ctx, { year: Number(text(form, 'year')), accounts: text(form, 'accounts').split(/[\s,;]+/).filter(Boolean) });
    return { message: 'Bewaard.' };
  });
}
