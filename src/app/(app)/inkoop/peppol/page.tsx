import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMoment } from '@/lib/moment';
import { notFound } from 'next/navigation';
import { requireSessionCtx } from '@/lib/session';
import { listPeppolDocuments } from '@/services/belgium/peppol-receive';
import { peppolStatus } from '@/services/belgium/peppol-settings';
import { getBookkeepingCountry } from '@/services/country';
import { fetchPeppol } from './actions';

export const metadata: Metadata = { title: 'Ontvangen via Peppol' };

/** What suppliers sent through Peppol, with the originals (BE67). */
export default async function PeppolInboxPage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const [status, { received }] = await Promise.all([peppolStatus(ctx), listPeppolDocuments(ctx)]);
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title="Ontvangen via Peppol" description="Daelder kijkt elk uur en zet nieuwe facturen als concept bij Inkoop." actions={<Button variant="outline" nativeButton={false} render={<Link href="/inkoop" />}>Terug naar inkoop</Button>} />
      {status?.receive ? <ActionForm action={fetchPeppol} needs="peppol.receive" submit="Nu ophalen" testId="peppol-fetch" /> : <p className="text-sm">Ontvangen staat uit. Een eigenaar zet het aan bij <Link className="underline" href="/instellingen/peppol">Instellingen, Peppol</Link>.</p>}
      <ul className="border-t border-rule" data-testid="peppol-received">
        {received.length === 0 && <li className="py-3 text-muted-foreground">Nog niets ontvangen.</li>}
        {received.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 border-b py-3 wrap-anywhere" data-testid="peppol-received-item">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">{r.sender}</span>
              {r.problem && <Badge variant="destructive">Niet ingelezen</Badge>}
              {r.environment === 'test' && <Badge variant="outline">Test</Badge>}
            </div>
            <p className="text-sm text-muted-foreground">{formatMoment(r.receivedAt)}</p>
            {r.problem && <p className="text-sm text-destructive">{r.problem}</p>}
            <p className="flex gap-4 text-sm">
              {r.purchaseDocumentId ? <Link className="underline" href={`/inkoop/${r.purchaseDocumentId}`}>Naar het inkoopstuk</Link> : !r.problem && <span className="text-muted-foreground">Het concept is verwijderd.</span>}
              <a className="underline" href={`/inkoop/peppol/${r.id}`}>Origineel downloaden</a>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
