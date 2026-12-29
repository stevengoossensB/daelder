import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatDateNl } from '@/core/sales-invoice';
import { allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getRecurringInvoice } from '@/services/recurring-invoices';
import { statusAction, updateAction } from '../actions';
import { RecurringFields } from '../fields';
import { everyMonths, statusLabel } from '../words';

export const metadata: Metadata = { title: 'Terugkerende factuur' };

function StatusButton({ id, status, children }: { id: string; status: 'active' | 'paused' | 'stopped'; children: string }) {
  return (
    <ActionForm action={statusAction} needs="recurring_invoice.save" submit={children} variant="outline">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
    </ActionForm>
  );
}

export default async function RecurringInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const r = await getRecurringInvoice(ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
    throw e;
  });
  const codes = await allVatCodes(ctx);
  const stopped = r.status === 'stopped';
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title={r.contactName} description={`${everyMonths(r.intervalMonths)}. ${statusLabel(r)}${r.status === 'active' && !r.ended ? `, volgende concept op ${formatDateNl(r.nextDate)}` : ''}.`} actions={<Button variant="outline" nativeButton={false} render={<Link href="/verkoop/terugkerend" />}>Alle terugkerende facturen</Button>} />
      {r.problem && <Alert><AlertDescription data-testid="recurring-problem">Het laatste concept kon niet worden gemaakt. {r.problem}</AlertDescription></Alert>}
      {!stopped && (
        <ActionForm key={`${r.nextDate}-${r.lines.length}`} action={updateAction} needs="recurring_invoice.save" submit="Opslaan" testId="recurring-form" keepValues>
          <input type="hidden" name="id" value={r.id} />
          <RecurringFields v={r} vatNames={new Map(codes.map((c) => [c.id, c.name]))} />
        </ActionForm>
      )}
      {!stopped && (
        <section className="flex flex-col gap-3 border-t border-rule pt-4 text-sm">
          <h2 className="text-lg">Pauzeren of stoppen</h2>
          <p className="text-muted-foreground">Na een pauze gaat het verder met de eerste periode vanaf die dag; wat ertussen viel, wordt niet meer gefactureerd. Stoppen kun je niet terugdraaien.</p>
          <div className="flex flex-wrap gap-3">
            {r.status === 'paused' ? <StatusButton id={r.id} status="active">Hervatten</StatusButton> : <StatusButton id={r.id} status="paused">Pauzeren</StatusButton>}
            <StatusButton id={r.id} status="stopped">Stoppen</StatusButton>
          </div>
        </section>
      )}
      <section className="flex flex-col gap-3 border-t border-rule pt-4 text-sm">
        <h2 className="text-lg">Laatste periodes</h2>
        <ul data-testid="recurring-periods">
          {r.periods.length === 0 && <li className="text-muted-foreground">Nog geen concept gemaakt.</li>}
          {r.periods.map((p) => (
            <li key={p.date} className="flex flex-wrap gap-x-3 border-b py-2">
              <span>{formatDateNl(p.date)}</span>
              {p.salesInvoiceId ? <Link className="underline underline-offset-4" href={`/verkoop/${p.salesInvoiceId}`}>{p.number ? `Factuur ${p.number}` : 'Concept'}</Link> : <span className="text-muted-foreground">Concept verwijderd</span>}
              {p.preparedOn > p.date && <span className="text-muted-foreground">Klaargezet op {formatDateNl(p.preparedOn)}, want Daelder stond uit.</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
