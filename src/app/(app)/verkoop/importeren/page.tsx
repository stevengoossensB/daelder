import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { SALES_IMPORT_COLUMNS, ZERO_VAT_CODES } from '@/services/belgium/sales-import';
import { getBookkeepingCountry } from '@/services/country';
import { ImportFlow } from './import-flow';

export const metadata: Metadata = { title: 'Oude facturen inlezen' };

/** Past sales invoices from an earlier program (BE55, BE56). */
export default async function VerkoopImportPage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  if (!(await sessionCan('sales_invoice.import'))) {
    return (
      <div>
        <PageHeader title="Oude facturen inlezen" />
        <RoleNotice back={{ href: '/verkoop', label: 'Terug naar verkoop' }} />
      </div>
    );
  }
  const [accounts, vatCodes] = await Promise.all([allLedgerAccounts(ctx), allVatCodes(ctx)]);
  const options = (type: string) => accounts.filter((a) => a.type === type && !a.archived && !a.systemRole).map((a) => ({ id: a.id, code: a.code, label: `${a.code} ${a.name}` }));
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageHeader
        title="Oude facturen inlezen"
        description="Neem verkoopfacturen en creditnota’s over uit een vorig programma, met hun eigen nummer, datum en bedragen."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/verkoop" />}>Terug naar verkoop</Button>}
      />
      <ImportFlow
        columns={SALES_IMPORT_COLUMNS}
        revenueAccounts={options('revenue')}
        openAccounts={options('asset')}
        zeroVatCodes={vatCodes.filter((c) => (ZERO_VAT_CODES as readonly string[]).includes(c.code)).map((c) => ({ id: c.code, label: `${c.code} ${c.name}` }))}
      />
    </div>
  );
}
