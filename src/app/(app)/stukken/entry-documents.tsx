'use client';

import { unstable_rethrow } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { useCan } from '@/components/access-provider';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { useEarlyInput } from '@/components/ui/early-input';
import type { ActionResult } from '@/lib/action';
import type { EntryDocument, EntryDocumentTarget } from '@/services/entry-documents';
import { attachDocument, removeDocument } from './actions';

const MAX_BYTES = 20 * 1024 * 1024;

/**
 * The documents with a manual entry or bank transaction (B238). `booked`: something was booked with them, also when
 * that was reversed; then they stay. Give it a `key` of the target, so that nothing is left of the previous one.
 */
export function EntryDocuments({ target, documents, booked, onChanged, headingClassName = 'text-sm font-semibold [font-stretch:normal]' }: { target: EntryDocumentTarget; documents: EntryDocument[]; booked: boolean; onChanged: () => void | Promise<void>; headingClassName?: string }) {
  const may = useCan();
  const canAttach = may('entry_document.attach');
  const canRemove = may('entry_document.remove') && !booked;
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const inputRef = useEarlyInput(input, {});

  if (!canAttach && documents.length === 0) return null;

  function change<T>(action: () => Promise<ActionResult<T>>, done?: (data: T) => void) {
    setError(null);
    setMessage(null);
    start(async () => {
      try {
        const r = await action();
        if (!r.ok) return setError(r.error);
        done?.(r.data);
        setRemoving(null);
        await onChanged();
      } catch (e) {
        // Signed out, or another administration in another tab: Next.js goes to that page.
        unstable_rethrow(e);
        setError('Dat is niet gelukt. Controleer de verbinding en probeer het opnieuw.');
      }
    });
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || pending) return;
    if (file.size > MAX_BYTES) return setError('Het bestand is groter dan 20 MB.');
    const data = new FormData();
    data.set('file', file);
    change(() => attachDocument(target, data), (r) => r.alreadyAttached && setMessage('Dit bestand stond er al bij.'));
  }

  return (
    <section aria-label="Stukken" className="flex flex-col items-start gap-2 text-sm" data-testid="entry-documents">
      <h2 className={headingClassName}>Stukken</h2>
      {documents.length > 0 && (
        <ul className="flex flex-col gap-1">
          {documents.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="entry-document">
              <a className="underline underline-offset-4 [overflow-wrap:anywhere]" href={`/stukken/${d.documentId}`} target="_blank" rel="noreferrer">
                {d.filename}
              </a>
              {canRemove && removing !== d.id && (
                <Button type="button" variant="remove" size="sm" disabled={pending} aria-label={`${d.filename} weghalen`} onClick={() => setRemoving(d.id)}>
                  Weghalen
                </Button>
              )}
              {canRemove && removing === d.id && (
                <span className="flex flex-wrap items-center gap-2.5">
                  Dit stuk weghalen?
                  <Button type="button" variant="destructive" size="sm" disabled={pending} onClick={() => change(() => removeDocument(d.id))}>
                    Ja, weghalen
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setRemoving(null)}>
                    Annuleren
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {canAttach && (
        <>
          <p className="text-muted-foreground empty:hidden">
            {documents.length === 0 && 'Bijvoorbeeld een contract, een brief of een berekening: pdf, foto of xml, maximaal 20 MB. Een bon of factuur hoort bij Inkoop. '}
            {booked && 'Er is al geboekt, dus wat je toevoegt blijft erbij.'}
          </p>
          <input ref={inputRef} type="file" accept="application/pdf,image/*,.xml,application/xml,text/xml" className="hidden" onChange={onPick} aria-label="Stuk toevoegen" data-testid="entry-document-input" />
          <Button type="button" variant="outline" disabled={pending} onClick={() => input.current?.click()}>
            {pending ? 'Bezig...' : 'Stuk toevoegen'}
          </Button>
        </>
      )}
      {message && <p className="text-muted-foreground" role="status">{message}</p>}
      <FormError error={error} />
    </section>
  );
}
