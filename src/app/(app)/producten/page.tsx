import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '@/components/money';
import { type SearchParams, uuidParam } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listProducts } from '@/services/products';

export const metadata: Metadata = { title: 'Producten' };

export default async function ProductenPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const cursor = uuidParam(await searchParams);
  const ctx = await requireSessionCtx();
  const { items, nextCursor } = await listProducts(ctx, { includeArchived: true, cursor });
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader title="Producten" description="Producten en diensten die je op facturen zet." actions={(await sessionCan('product.create')) && <Button nativeButton={false} render={<Link href="/producten/nieuw" />}>Nieuw product</Button>} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Naam</TableHead>
            <TableHead>Eenheid</TableHead>
            <TableHead className="text-right">Prijs (EUR)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && <TableRow><TableCell colSpan={3} className="text-muted-foreground">Nog geen producten.</TableCell></TableRow>}
          {items.map((p) => (
            <TableRow key={p.id} className="relative h-12 [transform:translate(0)]">
              <TableCell className="whitespace-normal"><Link className="font-medium underline-offset-4 after:absolute after:inset-0 hover:underline" href={`/producten/${p.id}`}>{p.name}</Link> {p.archived && <Badge variant="outline">Gearchiveerd</Badge>}</TableCell>
              <TableCell>{p.unit ?? ''}</TableCell>
              <TableCell className="text-right"><Money cents={p.unitPriceCents} bare /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {nextCursor && <div className="mt-4"><Button variant="outline" nativeButton={false} render={<Link href={`/producten?cursor=${nextCursor}`} />}>Volgende pagina</Button></div>}
    </div>
  );
}
