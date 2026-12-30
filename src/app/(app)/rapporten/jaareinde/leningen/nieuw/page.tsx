import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { requireSessionCtx } from '@/lib/session';
import { getLoanForm } from '@/services/belgium/loans';
import { getBookkeepingCountry } from '@/services/country';
import { ReportHeader } from '../../../shared';
import { createLoanAction } from '../actions';
import { LoanTerms } from '../terms';

export const metadata: Metadata = { title: 'Lening toevoegen' };

export default async function NieuweLeningPage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const accounts = await getLoanForm(ctx);
  const choice = (name: string, label: string, options: { id: string; label: string }[], standard: string) => (
    <Field label={label} htmlFor={`loan-${name}`}>
      <NativeSelect id={`loan-${name}`} name={name} defaultValue={options.find((a) => a.label.startsWith(standard))?.id ?? ''}>
        {options.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
      </NativeSelect>
    </Field>
  );
  return (
    <div className="max-w-2xl">
      <ReportHeader title="Lening toevoegen" description="Dit boekt niets. Het geld dat je ontving, boek je bij Bank op de rekening van de lening. Bedragen in EUR." />
      <ActionForm action={createLoanAction} needs="loan.create" submit="Toevoegen" testId="loan-form" keepValues className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
        <Field label="Naam" htmlFor="loan-name"><Input id="loan-name" name="name" maxLength={200} /></Field>
        <Field label="Geleend van" htmlFor="loan-lender"><Input id="loan-lender" name="lender" maxLength={200} /></Field>
        <div className="grid gap-5 @2xl/main:grid-cols-2">
          <Field label="Vanaf" htmlFor="loan-start" hint="De start van de lening. Begon ze voor de boekhouding in Daelder, neem dan de eerste dag van die boekhouding."><Input id="loan-start" name="startOn" type="date" /></Field>
          <Field label="Bedrag" htmlFor="loan-principal" hint="Wat er op die dag af te lossen was."><Input id="loan-principal" name="principal" inputMode="decimal" className="text-right" /></Field>
        </div>
        <LoanTerms id="loan" />
        {choice('longAccount', 'Rekening van de lening', accounts.long, '173000')}
        {choice('shortAccount', 'Rekening voor wat binnen het jaar vervalt', accounts.short, '423000')}
        <Field label="Waarvan al op die rekening (optioneel)" htmlFor="loan-short" hint="Alleen als de beginbalans dat deel al apart heeft."><Input id="loan-short" name="openingShort" inputMode="decimal" className="text-right" /></Field>
      </ActionForm>
    </div>
  );
}
