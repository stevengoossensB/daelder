import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { formatEuro, sumCents } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getBudgetAccount } from '@/services/budget';
import { ServiceError } from '@/services/context';
import { ReportHeader, param, parseYear } from '../../shared';
import { saveMonthsAction, saveYearAction } from '../actions';
import { MONTHS } from '../months';

export const metadata: Metadata = { title: 'Budget van een rekening' };

/** An amount as it is typed in a field. */
const typed = (cents: number) => formatEuro(cents).replace('EUR ', '');

export default async function BudgetRekeningPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const a = await getBudgetAccount(ctx, { year, ledgerAccountId: param(sp, 'rekening') ?? '' }).catch((e: unknown) => {
    if (e instanceof ServiceError) return null;
    throw e;
  });
  if (!a) notFound();
  const last = a.lastYearMonthCents;
  const fixed = (
    <>
      <input type="hidden" name="year" value={year} />
      <input type="hidden" name="account" value={a.id} />
    </>
  );
  return (
    <div className="max-w-3xl">
      <p className="mb-3 text-sm"><Link className="underline underline-offset-4" href={`/rapporten/budget?jaar=${year}`}>Terug naar het budget</Link></p>
      <ReportHeader title={`Budget ${year}, ${a.label}`} description="Omzet en kosten vul je allebei positief in. Bedragen in EUR." />
      <section>
        <h2 className="mb-3 text-lg">Een bedrag voor het hele jaar</h2>
        <ActionForm action={saveYearAction} needs="budget.save" submit="Verdelen en bewaren" testId="budget-year" keepValues className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
          {fixed}
          <div className="grid gap-5 @2xl/main:grid-cols-2">
            <Field label="Bedrag" htmlFor="budget-amount" hint={last ? `In ${year - 1}: ${formatEuro(sumCents(last))}.` : undefined}><Input id="budget-amount" name="amount" inputMode="decimal" defaultValue={a.monthCents ? typed(sumCents(a.monthCents)) : ''} className="text-right" /></Field>
            <Field label="Verdeling" htmlFor="budget-spread">
              <NativeSelect id="budget-spread" name="spread">
                <option value="even">Elke maand evenveel</option>
                {last?.some((c) => c !== 0) && <option value="last_year">Zoals vorig jaar</option>}
              </NativeSelect>
            </Field>
          </div>
        </ActionForm>
      </section>
      <section className="mt-10">
        <h2 className="mb-3 text-lg">Per maand</h2>
        <ActionForm action={saveMonthsAction} needs="budget.save" submit="Maanden bewaren" testId="budget-months" keepValues className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
          {fixed}
          <div className="grid gap-5 @lg/main:grid-cols-2 @2xl/main:grid-cols-3">
            {MONTHS.map((m, i) => (
              <Field key={m} label={m} htmlFor={`budget-month-${i + 1}`} hint={last ? `In ${year - 1}: ${formatEuro(last[i]!)}.` : undefined}>
                <Input id={`budget-month-${i + 1}`} name={`month-${i + 1}`} inputMode="decimal" defaultValue={a.monthCents ? typed(a.monthCents[i]!) : ''} className="text-right" />
              </Field>
            ))}
          </div>
        </ActionForm>
      </section>
    </div>
  );
}
