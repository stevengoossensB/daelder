import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { allLedgerAccounts, allProducts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getLegalFormProfile } from '@/services/legal-form';
import { getSalesInvoice } from '@/services/sales-invoices';
import { getVatPeriod } from '@/services/vat-period';
import { DraftEditor } from './draft-editor';
import { FinalView } from './final-view';

export const metadata: Metadata = { title: 'Factuur' };

export default async function FactuurPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const invoice = await getSalesInvoice(ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
    throw e;
  });
  if (invoice.status === 'final') return <FinalView ctx={ctx} invoice={invoice} />;
  const [vatCodes, accounts, products, vatPeriod, { words }] = await Promise.all([allVatCodes(ctx), allLedgerAccounts(ctx), allProducts(ctx), getVatPeriod(ctx), getLegalFormProfile(ctx)]);
  return <DraftEditor revenueWord={words.result.revenue} key={invoice.id} invoice={invoice} vatCodes={vatCodes} withVat={vatPeriod !== 'none'} accounts={accounts.filter((a) => a.type === 'revenue')} products={products} />;
}
