import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { formatEuro } from '@/core/money';
import { BELGIAN_CONSUMER_NOTE } from '@/core/payment-reminder';
import { formatDateNl } from '@/core/sales-invoice';
import { formatMoment } from '@/lib/moment';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { type InvoiceMailPreview, previewInvoiceMail } from '@/services/invoice-mails';
import { BankStateNote } from '../../bank-state';
import { MailForm } from '../mailen/mail-form';

export const metadata: Metadata = { title: 'Herinnering mailen' };

/** The same screen as for mailing an invoice, with the text and the open amount of a reminder (BE78). */
export default async function ReminderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const preview = await previewInvoiceMail(ctx, id, { reminder: true }).catch((e: unknown) => {
    if (!(e instanceof ServiceError)) throw e;
    if (e.code === 'not_found' || e.details) notFound();
    return e;
  });
  const back = <div><Button variant="outline" nativeButton={false} render={<Link href={`/verkoop/${id}`} />}>Terug naar de factuur</Button></div>;
  if (preview instanceof ServiceError || !preview.reminder) {
    return (
      <div className="flex max-w-3xl flex-col gap-4">
        <PageHeader title="Herinnering mailen" />
        {preview instanceof ServiceError && <Alert><AlertDescription>{preview.message}</AlertDescription></Alert>}
        {back}
      </div>
    );
  }
  const { reminder, previous } = preview;
  const notes = notesOf(previous, reminder);
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={`${reminder.number === 1 ? 'Eerste herinnering' : `Herinnering ${reminder.number}`} voor factuur ${preview.number}`} />
      <div className="flex flex-col gap-1">
        <p data-testid="reminder-open">
          Er staat {formatEuro(reminder.openCents)} open, {reminder.daysLate} {reminder.daysLate === 1 ? 'dag' : 'dagen'} te laat.
        </p>
        <BankStateNote bank={reminder.bank} />
      </div>
      {notes.length > 0 && <Alert data-testid="mail-notes"><AlertDescription>{notes.map((n) => <p key={n}>{n}</p>)}</AlertDescription></Alert>}
      {preview.replyTo === null ? (
        <>
          <Alert data-testid="no-reply-address">
            <AlertDescription>
              Je bedrijf heeft nog geen e-mailadres. Daar komen de antwoorden van je klant binnen.{' '}
              {(await sessionCan('administration.update')) ? <Link className="underline" href="/instellingen">Vul het in bij Instellingen</Link> : 'Vraag de eigenaar om het in te vullen bij Instellingen.'}
            </AlertDescription>
          </Alert>
          {back}
        </>
      ) : (
        <MailForm preview={preview} replyTo={preview.replyTo} />
      )}
    </div>
  );
}

function notesOf(previous: InvoiceMailPreview['previous'], reminder: NonNullable<InvoiceMailPreview['reminder']>): string[] {
  const notes: string[] = [];
  if (!reminder.due) notes.push(`Volgens je instellingen kan deze herinnering vanaf ${formatDateNl(reminder.from)}. Nu versturen kan ook.`);
  if (previous?.status === 'unknown') notes.push(`Van de mail van ${formatMoment(previous.createdAt)} is niet bekend of hij is verstuurd.`);
  if (previous?.status === 'sending') notes.push('Er wordt al een mail over deze factuur verstuurd.');
  if (reminder.belgianConsumer && reminder.number === 1) notes.push(BELGIAN_CONSUMER_NOTE);
  return notes;
}
