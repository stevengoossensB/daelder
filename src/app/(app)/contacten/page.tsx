import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { listContacts } from '@/services/contacts';

export const metadata: Metadata = { title: 'Contacten' };

export default async function ContactenPage({ searchParams }: { searchParams: Promise<{ q?: string; archief?: string }> }) {
  const { q, archief } = await searchParams;
  const ctx = await requireSessionCtx();
  const { items } = await listContacts(ctx, { search: q || undefined, includeArchived: archief === '1' });
  return (
    <div className="flex max-w-5xl flex-col">
      <PageHeader title="Contacten" description="Klanten en leveranciers." actions={<Button nativeButton={false} render={<Link href="/contacten/nieuw" />}>Nieuw contact</Button>} />
      <form className="mb-6 flex flex-wrap items-end gap-x-4 gap-y-3" action="/contacten">
        <div className="flex w-72 max-w-full flex-col gap-1.5">
          <Label htmlFor="q">Zoeken</Label>
          <Input id="q" name="q" defaultValue={q ?? ''} placeholder="Naam, plaats, e-mail of btw-nummer" />
        </div>
        <label className="flex min-h-10 items-center gap-2 text-sm" htmlFor="archief">
          <input id="archief" name="archief" value="1" type="checkbox" className="size-4" defaultChecked={archief === '1'} /> Toon gearchiveerd
        </label>
        <Button type="submit" variant="outline">Zoeken</Button>
      </form>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Naam</TableHead>
            <TableHead className="max-md:hidden">Plaats</TableHead>
            <TableHead className="max-md:hidden">E-mail</TableHead>
            <TableHead>Soort</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.length === 0 && (
            <TableRow><TableCell colSpan={4} className="text-muted-foreground">Geen contacten gevonden.</TableCell></TableRow>
          )}
          {items.map((c) => (
            <TableRow key={c.id} className="relative h-12 [transform:translate(0)]">
              <TableCell className="whitespace-normal"><Link className="font-medium underline-offset-4 after:absolute after:inset-0 hover:underline" href={`/contacten/${c.id}`}>{c.companyName}</Link> {c.archived && <Badge variant="outline">Gearchiveerd</Badge>}</TableCell>
              <TableCell className="max-md:hidden">{c.city ?? ''}</TableCell>
              <TableCell className="max-md:hidden">{c.email ?? ''}</TableCell>
              <TableCell>{[c.isCustomer && 'Klant', c.isSupplier && 'Leverancier'].filter(Boolean).join(', ')}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
