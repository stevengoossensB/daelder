import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { getVatPeriod } from '@/services/vat-period';
import { ProductForm } from '../product-form';

export const metadata: Metadata = { title: 'Nieuw product' };

export default async function NieuwProductPage() {
  const ctx = await requireSessionCtx();
  const [vatCodes, accounts, vatPeriod] = await Promise.all([allVatCodes(ctx), allLedgerAccounts(ctx), getVatPeriod(ctx)]);
  return (
    <div>
      <PageHeader title="Nieuw product" />
      <ProductForm vatCodes={vatCodes} withVat={vatPeriod !== 'none'} accounts={accounts} />
    </div>
  );
}
