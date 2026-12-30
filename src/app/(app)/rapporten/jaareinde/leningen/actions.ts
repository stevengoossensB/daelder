'use server';

import type { FormOutcome } from '@/components/action-form';
import { LOAN_METHODS, LoanError, parseSchedule } from '@/core/belgium/loans';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, optionalInteger, required, requiredCents, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { createLoan, createLoanYearEndDrafts, deleteLoan, rescheduleLoan } from '@/services/belgium/loans';
import { ServiceError } from '@/services/context';

type Result = Promise<ActionResult<FormOutcome>>;

/** A percentage with at most three decimals, in thousandths of a percent. */
function rateOf(form: FormData): number | undefined {
  const v = text(form, 'rate').replace('%', '').trim();
  if (!v) return undefined;
  const m = /^(\d{1,3})(?:[.,](\d{1,3}))?$/.exec(v);
  if (!m) throw new ServiceError('validation', 'Rentevoet: vul een percentage in, bijvoorbeeld 3,125.');
  return Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
}

function termsOf(form: FormData) {
  const method = LOAN_METHODS.find((m) => m === text(form, 'method'));
  if (!method) throw new ServiceError('validation', 'Kies hoe de lening wordt afgelost.');
  if (method === 'own') {
    try {
      return { method, instalments: parseSchedule(text(form, 'schedule')) };
    } catch (e) {
      if (e instanceof LoanError) throw new ServiceError('validation', e.message);
      throw e;
    }
  }
  return { method, rateMilli: rateOf(form), count: optionalInteger(form, 'count', 'Aantal termijnen'), monthsPer: Number(text(form, 'monthsPer')) as 1 | 3 | 6 | 12, firstDueOn: optional(form, 'firstDueOn') };
}

export async function createLoanAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await createLoan(ctx, {
      name: required(form, 'name', 'Vul een naam in.'),
      lender: required(form, 'lender', 'Vul in wie het geld leende.'),
      startOn: required(form, 'startOn', 'Vul de datum in.'),
      principalCents: requiredCents(form, 'principal', 'Bedrag'),
      openingShortCents: optionalCents(form, 'openingShort', 'Waarvan al binnen het jaar') ?? 0,
      longAccountId: optional(form, 'longAccount'),
      shortAccountId: optional(form, 'shortAccount'),
      ...termsOf(form),
    });
    return { href: '/rapporten/jaareinde/leningen' };
  });
}

export async function rescheduleLoanAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await rescheduleLoan(ctx, { id: text(form, 'id'), fromOn: required(form, 'fromOn', 'Vul in vanaf wanneer het nieuwe aflossingsplan geldt.'), principalCents: optionalCents(form, 'principal', 'Nog af te lossen'), ...termsOf(form) });
    return { message: 'Het nieuwe aflossingsplan is bewaard.' };
  });
}

export async function deleteLoanAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await deleteLoan(ctx, { id: text(form, 'id') });
    return { message: 'De lening is uit het register.' };
  });
}

export async function loanYearEndAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const { manualEntryIds } = await createLoanYearEndDrafts(ctx, { year: Number(text(form, 'year')) });
    return { message: manualEntryIds.length === 1 ? 'Er staat een concept klaar bij Memoriaal.' : 'Er staan twee concepten klaar bij Memoriaal: een op 31 december en een op 1 januari. Maak ze allebei definitief.' };
  });
}
