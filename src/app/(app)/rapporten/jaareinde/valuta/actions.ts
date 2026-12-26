'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, required, requiredCents, text } from '@/lib/form-values';
import { parseFxRateE6 } from '@/lib/fx-rate';
import { requireSessionCtx } from '@/lib/session';
import { createCurrencyAccount, createCurrencyMovement, createCurrencyValuation, setCurrencyStatement } from '@/services/belgium/currency';
import { ServiceError } from '@/services/context';

type Result = Promise<ActionResult<FormOutcome>>;

function rateOf(form: FormData): { rateE6: number; source: string } {
  const rateE6 = parseFxRateE6(text(form, 'rate'));
  if (rateE6 === null) throw new ServiceError('validation', 'Geen geldige koers, bijvoorbeeld 1,0850.');
  return { rateE6, source: required(form, 'rateSource', 'Zeg waar de koers vandaan komt, bijvoorbeeld ECB.') };
}

export async function createAccountAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const openingDate = optional(form, 'openingDate');
    await createCurrencyAccount(ctx, {
      name: required(form, 'name', 'Vul een naam in.'),
      kind: text(form, 'kind') as 'bank',
      currency: required(form, 'currency', 'Vul de munt in, bijvoorbeeld USD.').toUpperCase(),
      ledgerAccountId: optional(form, 'ledgerAccountId'),
      ...(openingDate ? { opening: { date: openingDate, foreignCents: requiredCents(form, 'openingForeign', 'Beginsaldo'), euroCents: requiredCents(form, 'openingEuro', 'Waarde in euro') } } : {}),
    });
    return { message: 'Toegevoegd.' };
  });
}

export async function createMovementAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const against = required(form, 'counterpart', 'Kies de tegenrekening.');
    const purchase = against.startsWith('purchase:');
    const euro = optionalCents(form, 'euro', 'Bedrag in euro');
    await createCurrencyMovement(ctx, {
      accountId: text(form, 'accountId'),
      date: required(form, 'date', 'Vul de datum in.'),
      description: required(form, 'description', 'Vul een omschrijving in.'),
      direction: text(form, 'direction') as 'in',
      foreignCents: requiredCents(form, 'foreign', 'Bedrag'),
      counterpart: purchase ? { type: 'purchase', purchaseDocumentId: against.slice(9) } : against === 'transfer' ? { type: 'transfer' } : { type: 'account', ledgerAccountId: against },
      ...(purchase ? {} : euro !== undefined ? { euroCents: euro } : { rate: rateOf(form) }),
    });
    return { message: 'Er staat een conceptboeking klaar bij Memoriaal.' };
  });
}

export async function setStatementAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await setCurrencyStatement(ctx, { accountId: text(form, 'accountId'), date: required(form, 'date', 'Vul de datum in.'), foreignCents: requiredCents(form, 'balance', 'Saldo') });
    return { message: 'Bewaard.' };
  });
}

export async function createValuationAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await createCurrencyValuation(ctx, { year: Number(text(form, 'year')), currency: text(form, 'currency'), rate: rateOf(form) });
    return { message: 'Er staan twee concepten klaar bij Memoriaal: op 31 december en op 1 januari.' };
  });
}
