'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalCents, requiredCents, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { saveBudget, startBudgetFromLastYear } from '@/services/budget';
import { ServiceError } from '@/services/context';

type Result = Promise<ActionResult<FormOutcome>>;

export async function startBudgetAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const typed = (optional(form, 'change') ?? '0').replace('%', '').replace(/^\+/, '').trim();
    const m = /^(-?)(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(typed);
    if (!m) throw new ServiceError('validation', 'Meer of minder: vul een percentage in, bijvoorbeeld 5 of -10.');
    const bps = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
    if (m[1] && bps > 10_000) throw new ServiceError('validation', 'Meer dan 100% minder kan niet.');
    await startBudgetFromLastYear(ctx, { year: Number(text(form, 'year')), changeBps: m[1] ? 0 - bps : bps });
    return { message: 'Het budget is ingevuld.' };
  });
}

const backTo = (form: FormData) => ({ href: `/rapporten/budget?jaar=${Number(text(form, 'year'))}` });

export async function saveMonthsAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const monthCents = Array.from({ length: 12 }, (_, i) => optionalCents(form, `month-${i + 1}`, `Maand ${i + 1}`) ?? 0);
    await saveBudget(ctx, { year: Number(text(form, 'year')), lines: [{ ledgerAccountId: text(form, 'account'), monthCents }] });
    return backTo(form);
  });
}

export async function saveYearAction(form: FormData): Result {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await saveBudget(ctx, { year: Number(text(form, 'year')), lines: [{ ledgerAccountId: text(form, 'account'), yearCents: requiredCents(form, 'amount', 'Bedrag'), spread: text(form, 'spread') === 'last_year' ? 'last_year' : 'even' }] });
    return backTo(form);
  });
}
