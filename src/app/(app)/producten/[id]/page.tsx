import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getProduct } from '@/services/products';
import { getLegalFormProfile } from '@/services/legal-form';
import { getRecordNumbering } from '@/services/record-numbers';
import { getVatPeriod } from '@/services/vat-period';
import { ProductForm } from '../product-form';

export const metadata: Metadata = { title: 'Product' };

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const [product, vatCodes, accounts, vatPeriod, { words }, numbering] = await Promise.all([
    getProduct(ctx, id).catch((e: unknown) => {
      if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
      throw e;
    }),
    allVatCodes(ctx, true),
    allLedgerAccounts(ctx),
    getVatPeriod(ctx),
    getLegalFormProfile(ctx),
    getRecordNumbering(ctx),
  ]);
  return (
    <div>
      <PageHeader title={product.name} />
      <ProductForm revenueWord={words.result.revenue} key={product.id} product={product} vatCodes={vatCodes} withVat={vatPeriod !== 'none'} accounts={accounts} numbered={numbering.product.enabled} />
    </div>
  );
}
