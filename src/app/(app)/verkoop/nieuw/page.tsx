import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { allContacts } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { RoleNotice } from '@/components/role-notice';
import { NewInvoiceForm } from './new-invoice-form';

export const metadata: Metadata = { title: 'Nieuwe factuur' };

export default async function NieuweFactuurPage() {
  const ctx = await requireSessionCtx();
  if (!(await sessionCan('sales_invoice.create_draft'))) {
    return (
      <div>
        <PageHeader title="Nieuwe factuur" />
        <RoleNotice back={{ href: '/verkoop', label: 'Terug naar verkoop' }} />
      </div>
    );
  }
  const items = await allContacts(ctx, 'customer');
  return (
    <div>
      <PageHeader title="Nieuwe factuur" description="Kies een klant. Daarna vul je de regels in." />
      <NewInvoiceForm customers={items.map((c) => ({ id: c.id, name: c.customerNumber ? `${c.companyName} (${c.customerNumber})` : c.companyName }))} />
    </div>
  );
}
