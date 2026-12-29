import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { PageHeader } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMoment } from '@/lib/moment';
import { type SearchParams, uuidParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { mailCollecting } from '@/services/mail-accounts';
import { listMailReceipts } from '@/services/mail-collect';
import { collectMail } from './actions';

export const metadata: Metadata = { title: 'Opgehaald uit de mailbox' };

/** The mails with purchase invoices, and what became of them (BE72). */
export default async function PurchaseMailPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const cursor = uuidParam(await searchParams);
  const ctx = await requireSessionCtx();
  const [status, { items, nextCursor }] = await Promise.all([mailCollecting(ctx), listMailReceipts(ctx, { cursor })]);
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <PageHeader title="Opgehaald uit de mailbox" description="Daelder kijkt elk uur en zet de facturen als concept bij Inkoop. Mails zonder factuur blijven in de map staan." actions={<Button variant="outline" nativeButton={false} render={<Link href="/inkoop" />}>Terug naar inkoop</Button>} />
      {status ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground" data-testid="mail-checked">{status.checkedAt ? `Laatst gekeken: ${formatMoment(status.checkedAt)}.` : 'Nog niet gekeken.'}</p>
          {status.problem && <p className="text-sm text-destructive" data-testid="mail-problem">{status.problem}</p>}
          <ActionForm action={collectMail} needs="purchase_mail.collect" submit="Nu ophalen" testId="mail-collect" />
        </div>
      ) : (
        <p className="text-sm">Ophalen staat uit. Een eigenaar zet het aan bij <Link className="underline" href="/instellingen/e-mail">Instellingen, E-mail</Link>.</p>
      )}
      <ul className="border-t border-rule" data-testid="mail-receipts">
        {items.length === 0 && <li className="py-3 text-muted-foreground">Nog niets opgehaald.</li>}
        {items.map((m) => (
          <li key={m.id} className="flex flex-col gap-1 border-b py-3 wrap-anywhere" data-testid="mail-receipt">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold">{m.subject ?? 'Zonder onderwerp'}</span>
              {!m.readable && <Badge variant="destructive">Niet ingelezen</Badge>}
            </div>
            <p className="text-sm text-muted-foreground">{[m.sender, m.sentAt && formatMoment(m.sentAt)].filter(Boolean).join(', ')}</p>
            {m.note && <p className="text-sm whitespace-pre-line text-destructive">{m.note}</p>}
            {!m.readable && <p className="text-sm">De mail staat nog in de map met facturen.</p>}
            {m.documents.map((d) => (
              <p key={d.filename + d.purchaseDocumentId} className="text-sm">
                {d.purchaseDocumentId ? <Link className="underline" href={`/inkoop/${d.purchaseDocumentId}`}>{d.filename}</Link> : <span>{d.filename}: het concept is verwijderd.</span>}
                {d.known && <span className="text-muted-foreground"> (was er al)</span>}
              </p>
            ))}
          </li>
        ))}
      </ul>
      {nextCursor && <div><Button variant="outline" nativeButton={false} render={<Link href={`/inkoop/mail?cursor=${nextCursor}`} />}>Volgende pagina</Button></div>}
    </div>
  );
}
