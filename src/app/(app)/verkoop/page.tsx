import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '@/components/money';
import { formatDateNl, signedAmount } from '@/core/sales-invoice';
import { type SearchParams, uuidParam } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { todayInNetherlands } from '@/services/reports';
import { listSalesInvoices } from '@/services/sales-invoices';
import { ImportedBadge } from '@/components/imported-badge';
import { isImportedInvoice } from '@/lib/imported';
import { StatusBadge } from './status-badge';

export const metadata: Metadata = { title: 'Verkoop' };

export default async function VerkoopPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const cursor = uuidParam(await searchParams);
  const ctx = await requireSessionCtx();
  const { items, nextCursor } = await listSalesInvoices(ctx, { cursor });
  const today = todayInNetherlands();
  const canImport = (await getBookkeepingCountry(ctx)) === 'BE' && (await sessionCan('sales_invoice.import'));
  return (
    <div className="flex max-w-5xl flex-col">
      <PageHeader title="Verkoop" description="Verkoopfacturen en creditfacturen." actions={<>
        <Button variant="outline" nativeButton={false} render={<Link href="/verkoop/herinneringen" />}>Herinneringen</Button>
        <Button variant="outline" nativeButton={false} render={<Link href="/verkoop/terugkerend" />}>Terugkerende facturen</Button>
        {canImport && <Button variant="outline" nativeButton={false} render={<Link href="/verkoop/importeren" />}>Oude facturen inlezen</Button>}
        {(await sessionCan('sales_invoice.create_draft')) && <Button nativeButton={false} render={<Link href="/verkoop/nieuw" />}>Nieuwe factuur</Button>}
      </>} />
      <Table data-testid="invoice-list">
        <TableHeader>
          <TableRow className="max-md:flex max-md:justify-between">
            <TableHead className="max-md:px-0">Nummer</TableHead>
            <TableHead className="max-md:hidden">Datum</TableHead>
            <TableHead className="max-md:hidden">Klant</TableHead>
            <TableHead className="text-right max-md:border-l-0! max-md:px-0">Totaal (EUR)</TableHead>
            <TableHead className="max-md:hidden">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && <TableRow><TableCell colSpan={5} className="text-muted-foreground">Nog geen facturen.</TableCell></TableRow>}
          {items.map((i) => (
            <TableRow key={i.id} className="relative md:h-12 [transform:translate(0)] max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:py-2">
              <TableCell className="max-md:row-start-1 max-md:col-start-1 max-md:p-0">
                <Link className="font-medium underline-offset-4 after:absolute after:inset-0 hover:underline" href={`/verkoop/${i.id}`}>{i.number ?? 'Concept'}</Link>
                {i.kind === 'credit_note' && <span className="ml-2 text-xs text-muted-foreground">Creditfactuur</span>}
              </TableCell>
              <TableCell className="max-md:hidden">{formatDateNl(i.invoiceDate)}</TableCell>
              <TableCell className="whitespace-normal max-md:row-start-2 max-md:col-start-1 max-md:p-0">{i.contactName}</TableCell>
              <TableCell className="text-right max-md:border-l-0! max-md:row-start-1 max-md:col-start-2 max-md:justify-self-end max-md:p-0"><Money cents={signedAmount(i.kind, i.totalCents)} bare /></TableCell>
              <TableCell className="max-md:row-start-2 max-md:col-start-2 max-md:justify-self-end max-md:p-0"><div className="flex flex-wrap gap-1 max-md:justify-end">{!(i.kind === 'credit_note' && i.importTreatment === 'reference' && !i.openCents) && <StatusBadge status={i.status} paid={i.paid} overdue={i.kind === 'invoice' && i.dueDate !== null && i.dueDate < today} />}{(isImportedInvoice(i) || i.importTreatment !== null) && <ImportedBadge />}</div></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {nextCursor && <div className="mt-4"><Button variant="outline" nativeButton={false} render={<Link href={`/verkoop?cursor=${nextCursor}`} />}>Volgende pagina</Button></div>}
    </div>
  );
}
