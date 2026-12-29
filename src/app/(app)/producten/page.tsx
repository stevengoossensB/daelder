import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Money } from '@/components/money';
import { type SearchParams, searchParam, uuidParam } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listProducts } from '@/services/products';

export const metadata: Metadata = { title: 'Producten' };

export default async function ProductenPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const q = searchParam(sp);
  const ctx = await requireSessionCtx();
  const { items, nextCursor } = await listProducts(ctx, { search: q, includeArchived: true, cursor: uuidParam(sp) });
  const numbered = items.some((p) => p.productNumber);
  const next = new URLSearchParams({ ...(q ? { q } : {}), ...(nextCursor ? { cursor: nextCursor } : {}) });
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader title="Producten" description="Producten en diensten die je op facturen zet." actions={(await sessionCan('product.create')) && <Button nativeButton={false} render={<Link href="/producten/nieuw" />}>Nieuw product</Button>} />
      <form key={q ?? ''} className="mb-6 flex flex-wrap items-end gap-x-4 gap-y-3" action="/producten">
        <div className="flex w-72 max-w-full flex-col gap-1.5">
          <Label htmlFor="q">Zoeken</Label>
          <Input id="q" name="q" defaultValue={q ?? ''} placeholder="Naam of nummer" />
        </div>
        <Button type="submit" variant="outline">Zoeken</Button>
      </form>
      <Table>
        <TableHeader>
          <TableRow>
            {numbered && <TableHead className="w-px">Nummer</TableHead>}
            <TableHead>Naam</TableHead>
            <TableHead>Eenheid</TableHead>
            <TableHead className="text-right">Prijs (EUR)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && <TableRow><TableCell colSpan={4} className="text-muted-foreground">{q ? 'Geen producten gevonden.' : 'Nog geen producten.'}</TableCell></TableRow>}
          {items.map((p) => (
            <TableRow key={p.id} className="relative h-12 [transform:translate(0)]">
              {numbered && <TableCell className="tabular-nums">{p.productNumber ?? ''}</TableCell>}
              <TableCell className="whitespace-normal"><Link className="font-medium underline-offset-4 after:absolute after:inset-0 hover:underline" href={`/producten/${p.id}`}>{p.name}</Link> {p.archived && <Badge variant="outline">Gearchiveerd</Badge>}</TableCell>
              <TableCell>{p.unit ?? ''}</TableCell>
              <TableCell className="text-right"><Money cents={p.unitPriceCents} bare /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {nextCursor && <div className="mt-4"><Button variant="outline" nativeButton={false} render={<Link href={`/producten?${next}`} />}>Volgende pagina</Button></div>}
    </div>
  );
}
