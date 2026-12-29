import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/form-bits';
import { nextPeriod } from '@/core/recurring';
import { today } from '@/core/today';
import { allVatCodes } from '@/lib/lookups';
import { type SearchParams, uuidParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getSalesInvoice } from '@/services/sales-invoices';
import { createAction } from '../actions';
import { RecurringFields } from '../fields';

export const metadata: Metadata = { title: 'Factuur laten terugkeren' };

export default async function NewRecurringPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const id = uuidParam(await searchParams, 'factuur');
  if (!id) notFound();
  const ctx = await requireSessionCtx();
  const invoice = await getSalesInvoice(ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError) notFound();
    throw e;
  });
  if (invoice.kind !== 'invoice') notFound();
  const codes = await allVatCodes(ctx);
  // A month after the invoice itself, or today when that has passed.
  const following = nextPeriod(invoice.invoiceDate, 1, Number(invoice.invoiceDate.slice(8)));
  const nextDate = following < today() ? today() : following;
  return (
    <div className="max-w-4xl">
      <PageHeader title="Factuur laten terugkeren" description={`Voor ${invoice.contactName}, gemaakt van ${invoice.number ? `factuur ${invoice.number}` : 'een concept'}. De factuur zelf verandert niet.`} />
      <ActionForm action={createAction} needs="recurring_invoice.save" submit="Bewaren" testId="recurring-form" keepValues>
        <input type="hidden" name="invoiceId" value={invoice.id} />
        <RecurringFields v={{ intervalMonths: 1, nextDate, endDate: null, reference: invoice.reference, notes: invoice.notes, lines: invoice.lines }} vatNames={new Map(codes.map((c) => [c.id, c.name]))} />
      </ActionForm>
    </div>
  );
}
