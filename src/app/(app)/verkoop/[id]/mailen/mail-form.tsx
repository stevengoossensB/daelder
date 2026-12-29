'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { MAX_BODY, MAX_SUBJECT, placeholdersLeft } from '@/core/invoice-mail';
import type { InvoiceMailPreview } from '@/services/invoice-mails';
import { sendMail } from './actions';

/** The whole mail before it goes out. What is on the screen is what the customer gets. */
export function MailForm({ preview: p, replyTo }: { preview: InvoiceMailPreview; replyTo: string }) {
  const [to, setTo] = useState(p.to);
  const [saveAddress, setSaveAddress] = useState(p.canSaveAddress);
  const [subject, setSubject] = useState(p.subject);
  const [body, setBody] = useState(p.body);
  const [sequenceNo, setSequenceNo] = useState(p.sequenceNo);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const left = placeholdersLeft({ subject, body });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const r = await sendMail({ invoiceId: p.invoiceId, to, subject, body, sequenceNo, saveAddress: p.canSaveAddress && saveAddress, ...(p.reminder && { reminderOpenCents: p.reminder.openCents }) });
      if (!r.ok) return setError(r.error);
      // It certainly did not go out, and the next try is a new mail.
      setSequenceNo(sequenceNo + 1);
      setError(`De mail is niet verstuurd. ${r.data.problem}`);
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-5" data-testid="mail-form">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 border-t border-rule pt-4 wrap-anywhere">
        <dt className="text-muted-foreground">Van</dt>
        <dd data-testid="mail-from">{p.fromName} &lt;{p.from}&gt;</dd>
        <dt className="text-muted-foreground">Antwoord aan</dt>
        <dd data-testid="mail-reply-to">{replyTo}</dd>
        <dt className="text-muted-foreground">{p.eInvoice ? 'Bijlagen' : 'Bijlage'}</dt>
        <dd data-testid="mail-attachments"><a className="underline" href={`/verkoop/${p.invoiceId}/pdf`} target="_blank" rel="noreferrer">{p.attachment}</a>{p.eInvoice && <>{' en de '}<a className="underline" href={`/verkoop/${p.invoiceId}/e-factuur`}>e-factuur (UBL)</a></>}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <FieldSheet>
          <Field label="Aan" htmlFor="mail-to" className="w-full"><Input id="mail-to" type="email" required maxLength={320} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Onderwerp" htmlFor="mail-subject" className="w-full"><Input id="mail-subject" required maxLength={MAX_SUBJECT} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label="Tekst" htmlFor="mail-body" className="w-full"><Textarea id="mail-body" required maxLength={MAX_BODY} className="min-h-64" value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        </FieldSheet>
        {p.canSaveAddress && (
          <label htmlFor="mail-save-address" className="flex items-center gap-2">
            <Choice id="mail-save-address" type="checkbox" className="size-4 shrink-0 accent-primary" checked={saveAddress} onChange={(e) => setSaveAddress(e.target.checked)} />
            E-mailadres bij de klant bewaren
          </label>
        )}
      </div>
      {left.length > 0 && <p className="text-sm text-destructive" data-testid="placeholders-left">In de mail staat nog {left.join(', ')}. Vervang dat of haal het weg.</p>}
      <FormError error={error} />
      <div className="flex flex-wrap items-center gap-2.5">
        <Button type="submit" disabled={pending || left.length > 0}>{pending ? 'Wordt verstuurd' : 'Versturen'}</Button>
        <Button variant="link" className="px-0" nativeButton={false} render={<Link href={`/verkoop/${p.invoiceId}`} />}>Annuleren</Button>
      </div>
    </form>
  );
}
