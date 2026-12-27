import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { RoleNotice } from '@/components/role-notice';
import { getLegalFormProfile } from '@/services/legal-form';
import { getVatPeriod } from '@/services/vat-period';
import { ProductForm } from '../product-form';

export const metadata: Metadata = { title: 'Nieuw product' };

export default async function NieuwProductPage() {
  const ctx = await requireSessionCtx();
  if (!(await sessionCan('product.create'))) {
    return (
      <div>
        <PageHeader title="Nieuw product" />
        <RoleNotice back={{ href: '/producten', label: 'Terug naar producten' }} />
      </div>
    );
  }
  const [vatCodes, accounts, vatPeriod, { words }] = await Promise.all([allVatCodes(ctx), allLedgerAccounts(ctx), getVatPeriod(ctx), getLegalFormProfile(ctx)]);
  return (
    <div>
      <PageHeader title="Nieuw product" />
      <ProductForm revenueWord={words.result.revenue} vatCodes={vatCodes} withVat={vatPeriod !== 'none'} accounts={accounts} />
    </div>
  );
}
