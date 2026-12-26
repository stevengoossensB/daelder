'use server';

import type { FormOutcome } from '@/components/action-form';
import type { PayrollKey } from '@/core/belgium/payroll';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalCents, required, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { explainPayrollDifference, savePayrollStatement, setNoWages } from '@/services/belgium/payroll';

type Result = Promise<ActionResult<FormOutcome>>;

export async function savePayrollAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const cents = (name: string, label: string) => optionalCents(form, name, label) ?? 0;
    const month = text(form, 'month');
    await savePayrollStatement(ctx, {
      period: `${text(form, 'year')}${month && `-${month}`}`,
      staffGrossCents: cents('staffGross', 'Brutoloon personeel'),
      directorGrossCents: cents('directorGross', 'Bruto bestuurders'),
      employerCents: cents('employer', 'Werkgeversbijdragen'),
      employeeCents: cents('employee', 'Werknemersbijdragen'),
      withholdingCents: cents('withholding', 'Bedrijfsvoorheffing'),
      otherCents: cents('other', 'Andere inhoudingen'),
      netCents: cents('net', 'Nettoloon'),
    });
    return { message: 'Er staat een conceptboeking klaar bij Memoriaal.' };
  });
}

export async function setNoWagesAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await setNoWages(ctx, { year: Number(text(form, 'year')), noWages: text(form, 'noWages') === 'yes' });
    return { message: 'Bewaard.' };
  });
}

export async function explainAction(form: FormData): Result {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await explainPayrollDifference(ctx, {
      year: Number(text(form, 'year')),
      key: text(form, 'key') as PayrollKey,
      differenceCents: Number(text(form, 'difference')),
      name: required(form, 'name', 'Vul in wie dit uitlegt.'),
      text: required(form, 'text', 'Leg het verschil uit.'),
    });
    return { message: 'Bewaard.' };
  });
}
