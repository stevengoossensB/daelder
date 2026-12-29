import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { BELGIAN_MAIL_NOTE } from '@/core/belgium/invoice-mail';
import { formatMoment } from '@/lib/moment';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { type InvoiceMailPreview, previewInvoiceMail } from '@/services/invoice-mails';
import { MailForm } from './mail-form';

export const metadata: Metadata = { title: 'Factuur mailen' };

export default async function MailenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const preview = await previewInvoiceMail(ctx, id).catch((e: unknown) => {
    if (!(e instanceof ServiceError)) throw e;
    // An address that is no id is a validation error with the details of the check.
    if (e.code === 'not_found' || e.details) notFound();
    return e;
  });
  if (preview instanceof ServiceError) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title="Factuur mailen" />
        <Alert><AlertDescription>{preview.message}</AlertDescription></Alert>
        <BackLink id={id} />
      </div>
    );
  }
  const mayChangeCompany = await sessionCan('administration.update');
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={`${preview.kind === 'credit_note' ? 'Creditfactuur' : 'Factuur'} ${preview.number} mailen`} />
      <Notes preview={preview} />
      {preview.replyTo === null ? (
        <>
          <Alert data-testid="no-reply-address">
            <AlertDescription>
              Je bedrijf heeft nog geen e-mailadres. Daar komen de antwoorden van je klant binnen.{' '}
              {mayChangeCompany ? <Link className="underline" href="/instellingen">Vul het in bij Instellingen</Link> : 'Vraag de eigenaar om het in te vullen bij Instellingen.'}
            </AlertDescription>
          </Alert>
          <BackLink id={id} />
        </>
      ) : (
        <MailForm preview={preview} replyTo={preview.replyTo} />
      )}
    </div>
  );
}

function BackLink({ id }: { id: string }) {
  return <div><Button variant="outline" nativeButton={false} render={<Link href={`/verkoop/${id}`} />}>Terug naar de factuur</Button></div>;
}

/** What to know before mailing this one. */
function Notes({ preview: { previous, settled, needsPeppol } }: { preview: InvoiceMailPreview }) {
  const notes: string[] = [];
  if (previous?.status === 'sent') notes.push(`Al gemaild op ${formatMoment(previous.createdAt)} naar ${previous.to}. Je klant krijgt dezelfde pdf nog een keer.`);
  if (previous?.status === 'unknown') notes.push(`Van de mail van ${formatMoment(previous.createdAt)} is niet bekend of hij is verstuurd. Mail je opnieuw, dan kan je klant hem dubbel krijgen.`);
  if (previous?.status === 'sending') notes.push('Er wordt al een mail over deze factuur verstuurd.');
  if (settled) notes.push('Op deze factuur staat niets meer open. Pas de tekst aan als die nog om betaling vraagt.');
  if (needsPeppol) notes.push(BELGIAN_MAIL_NOTE);
  if (notes.length === 0) return null;
  return <Alert data-testid="mail-notes"><AlertDescription>{notes.map((n) => <p key={n}>{n}</p>)}</AlertDescription></Alert>;
}
