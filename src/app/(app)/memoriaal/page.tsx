import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '@/components/money';
import { formatDateNl } from '@/core/sales-invoice';
import { type SearchParams, uuidParam } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listManualEntries } from '@/services/manual-entries';

export const metadata: Metadata = { title: 'Memoriaal' };

const status = (s: string) => <Badge variant={s === 'posted' ? 'secondary' : 'outline'}>{s === 'posted' ? 'Definitief' : 'Concept'}</Badge>;

export default async function MemoriaalPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const cursor = uuidParam(await searchParams);
  const ctx = await requireSessionCtx();
  const { items, nextCursor } = await listManualEntries(ctx, { cursor });
  return (
    <div className="flex max-w-5xl flex-col">
      <PageHeader
        title="Memoriaal"
        description="Handmatige boekingen voor correcties, ook van een bankboeking in een afgesloten boekjaar. Een concept kun je vrij wijzigen; een definitieve boeking niet meer."
        actions={(await sessionCan('manual_entry.create_draft')) && <Button nativeButton={false} render={<Link href="/memoriaal/nieuw" />}>Nieuwe memoriaalboeking</Button>}
      />
      <Table data-testid="manual-entry-list">
        <TableHeader>
          <TableRow>
            <TableHead>Datum</TableHead>
            <TableHead>Omschrijving</TableHead>
            <TableHead className="@max-xl/main:hidden">Status</TableHead>
            <TableHead className="@max-xl/main:hidden">Post</TableHead>
            <TableHead className="text-right">Bedrag (EUR)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                Nog geen memoriaalboekingen.
              </TableCell>
            </TableRow>
          )}
          {items.map((e) => (
            <TableRow key={e.id}>
              <TableCell>{formatDateNl(e.date)}</TableCell>
              <TableCell className="whitespace-normal">
                <Link className="font-medium underline-offset-4 hover:underline" href={`/memoriaal/${e.id}`}>
                  {e.description}
                </Link>
                <div className="mt-1 @xl/main:hidden">{status(e.status)}</div>
              </TableCell>
              <TableCell className="@max-xl/main:hidden">{status(e.status)}</TableCell>
              <TableCell className="tabular-nums @max-xl/main:hidden">{e.entryNo ?? '-'}</TableCell>
              <TableCell className="text-right">
                <Money cents={e.debitCents} bare />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {nextCursor && (
        <div className="mt-4">
          <Button variant="outline" nativeButton={false} render={<Link href={`/memoriaal?cursor=${nextCursor}`} />}>Volgende pagina</Button>
        </div>
      )}
    </div>
  );
}
