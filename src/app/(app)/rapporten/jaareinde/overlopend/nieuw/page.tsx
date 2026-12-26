import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { formatEuro } from '@/core/money';
import { param } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { getAccrualSource } from '@/services/belgium/accruals';
import { ServiceError } from '@/services/context';
import { getBookkeepingCountry } from '@/services/country';
import { ReportHeader, formatDateNl } from '../../../shared';
import { createAccrualAction } from '../actions';

export const metadata: Metadata = { title: 'Over twee jaren verdelen' };

export default async function NieuwOverlopendPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const source = await getAccrualSource(ctx, param(sp, 'boeking') ?? '').catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
    throw e;
  });
  const year = Number(source.date.slice(0, 4));
  return (
    <div className="max-w-2xl">
      <ReportHeader title="Over twee jaren verdelen" description={`Boeking ${source.entryNo} van ${formatDateNl(source.date)}: ${source.description}`} />
      <ActionForm action={createAccrualAction} needs="accrual.create_draft" submit="Beide concepten maken" testId="accrual-form" className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
        <input type="hidden" name="entry" value={source.journalEntryId} />
        <Field label="Rekening" htmlFor="accrual-account" hint="Bedragen zonder de btw die je aftrekt. De btw-aangifte verandert niet.">
          <NativeSelect id="accrual-account" name="account" defaultValue={source.accounts[0]?.id}>
            {source.accounts.map((a) => <option key={a.id} value={a.id}>{`${a.code} ${a.name}: nog ${formatEuro(a.openCents)} te verdelen`}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Het deel hoort bij" htmlFor="accrual-direction">
          <NativeSelect id="accrual-direction" name="direction" defaultValue="next">
            <option value="next">{`${year + 1}: vooraf betaald of ontvangen`}</option>
            <option value="previous">{`${year - 1}: achteraf gefactureerd`}</option>
          </NativeSelect>
        </Field>
        <Field label="Bedrag voor dat jaar" htmlFor="accrual-amount" hint="Of laat dit leeg en vul de periode in: dan telt Daelder de dagen."><Input id="accrual-amount" name="amount" inputMode="decimal" className="max-w-56 text-right" /></Field>
        <div className="grid gap-5 @2xl/main:grid-cols-2">
          <Field label="Periode van" htmlFor="accrual-from"><Input id="accrual-from" name="from" type="date" className="max-w-56" /></Field>
          <Field label="Periode tot en met" htmlFor="accrual-to"><Input id="accrual-to" name="to" type="date" className="max-w-56" /></Field>
        </div>
      </ActionForm>
      <p className="mt-4 text-sm text-muted-foreground">Er wordt nog niets geboekt. Je maakt beide boekingen daarna samen definitief.</p>
    </div>
  );
}
