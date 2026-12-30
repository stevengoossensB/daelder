import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '@/components/money';
import { formatDateNl } from '@/core/sales-invoice';
import { type SearchParams, uuidParam } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { peppolStatus } from '@/services/belgium/peppol-settings';
import { mailCollecting } from '@/services/mail-accounts';
import { getReadingBatch } from '@/services/belgium/purchase-batch';
import { getBookkeepingCountry } from '@/services/country';
import { listPurchaseDocuments } from '@/services/purchases';
import { BatchPanel } from './batch-panel';
import { ExtractionBadge, PurchaseStatusBadge } from './status-badge';
import { UploadArea } from './upload-area';
import { ImportedBadge } from '@/components/imported-badge';
import { isImportedPurchase } from '@/lib/imported';

export const metadata: Metadata = { title: 'Inkoop' };

export default async function InkoopPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const cursor = uuidParam(await searchParams);
  const ctx = await requireSessionCtx();
  const { items, nextCursor } = await listPurchaseDocuments(ctx, { cursor });
  const canUpload = await sessionCan('purchase_document.upload');
  const [peppol, mail] = await Promise.all([peppolStatus(ctx), mailCollecting(ctx)]);
  const batch = canUpload && (await getBookkeepingCountry(ctx)) === 'BE' ? await getReadingBatch(ctx) : null;
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <PageHeader title="Inkoop" description={canUpload ? 'Bonnen en inkoopfacturen. Upload een of meer stukken, controleer elk voorstel en boek.' : 'Bonnen en inkoopfacturen.'} actions={<><Button variant="outline" nativeButton={false} render={<Link href="/inkoop/betalen" />}>Betalen</Button>{mail && <Button variant="outline" nativeButton={false} render={<Link href="/inkoop/mail" />}>Uit de mailbox</Button>}{peppol?.receive && <Button variant="outline" nativeButton={false} render={<Link href="/inkoop/peppol" />}>Ontvangen via Peppol</Button>}</>} />
      {canUpload && <UploadArea readLater={batch?.available} />}
      {batch && <BatchPanel batch={batch} />}
      <Table data-testid="purchase-list">
        <TableHeader>
          <TableRow className="max-md:flex max-md:justify-between">
            <TableHead className="max-md:px-0">Datum</TableHead>
            <TableHead className="max-md:hidden">Leverancier</TableHead>
            <TableHead className="max-md:hidden">Omschrijving</TableHead>
            <TableHead className="text-right max-md:border-l-0! max-md:px-0">Totaal (EUR)</TableHead>
            <TableHead className="max-md:hidden">Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && <TableRow><TableCell colSpan={5} className="text-muted-foreground">Nog geen inkoopstukken.</TableCell></TableRow>}
          {items.map((d) => (
            <TableRow key={d.id} className="relative md:h-12 [transform:translate(0)] max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:py-2">
              <TableCell className="max-md:row-start-1 max-md:col-start-1 max-md:p-0">
                <Link className="font-medium underline-offset-4 after:absolute after:inset-0 hover:underline" href={`/inkoop/${d.id}`}>{d.invoiceDate ? formatDateNl(d.invoiceDate) : 'Zonder datum'}</Link>
              </TableCell>
              <TableCell className="whitespace-normal max-md:row-start-2 max-md:col-start-1 max-md:p-0">{d.contactName ?? <span className="text-muted-foreground">Nog te kiezen</span>}</TableCell>
              <TableCell className="whitespace-normal max-md:hidden">{d.description ?? d.invoiceNumber ?? ''}</TableCell>
              <TableCell className="text-right max-md:border-l-0! max-md:row-start-1 max-md:col-start-2 max-md:justify-self-end max-md:p-0">
                {d.totalCents === null ? '' : <Money cents={d.totalCents} bare />}
                {d.currency !== 'EUR' && <span className="ml-1 text-xs text-muted-foreground">({d.currency})</span>}
              </TableCell>
              <TableCell className="max-md:row-start-2 max-md:col-start-2 max-md:justify-self-end max-md:p-0">
                <div className="flex flex-wrap gap-1 max-md:max-w-44 max-md:justify-end">
                  <PurchaseStatusBadge status={d.status} paid={d.paid} />
                  {d.status === 'draft' && <ExtractionBadge status={d.extractionStatus} />}
                  {isImportedPurchase(d) && <ImportedBadge />}
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {nextCursor && <div><Button variant="outline" nativeButton={false} render={<Link href={`/inkoop?cursor=${nextCursor}`} />}>Volgende pagina</Button></div>}
    </div>
  );
}
