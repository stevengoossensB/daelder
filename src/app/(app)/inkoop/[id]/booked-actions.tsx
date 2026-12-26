'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { privatePayment, reverseDocument, undoPrivatePayment } from '../actions';

export function BookedActions({ id, canPay, privatePaidLabel, canUndoPayment, canReverse, defaultDate }: { id: string; canPay: boolean; privatePaidLabel: string; canUndoPayment: boolean; canReverse: boolean; defaultDate: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(defaultDate);
  /** Which reversal is being asked for: of the document, or of its private payment. */
  const [reversing, setReversing] = useState<'document' | 'payment' | null>(null);
  const [pending, start] = useTransition();

  if (!canPay && !canUndoPayment && !canReverse) return null;

  function open(what: 'document' | 'payment') {
    setError(null);
    setReversing(what);
  }

  function confirmReversal() {
    setError(null);
    start(async () => {
      if (reversing === 'document') {
        const r = await reverseDocument(id, date);
        if (r && !r.ok) setError(r.error);
        return;
      }
      const r = await undoPrivatePayment(id, date);
      if (!r.ok) return setError(r.error);
      setReversing(null);
      router.refresh();
    });
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {canPay && (
          <Button
            type="button"
            variant="link"
            className="px-0"
            disabled={pending}
            onClick={() => {
              setError(null);
              start(async () => {
                const r = await privatePayment(id);
                if (r.ok) router.refresh();
                else setError(r.error);
              });
            }}
          >
            {privatePaidLabel}
          </Button>
        )}
        {canUndoPayment && !reversing && <Button type="button" variant="link" className="px-0 text-destructive" disabled={pending} onClick={() => open('payment')}>{privatePaidLabel} terugdraaien</Button>}
        {canReverse && !reversing && <Button type="button" variant="link" className="px-0 text-destructive" disabled={pending} onClick={() => open('document')}>Tegenboeken</Button>}
      </div>
      {reversing && (
        <div className="flex flex-wrap items-end gap-2" data-testid={reversing === 'document' ? 'reverse-form' : 'reverse-private-form'}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="reverseDate">Datum tegenboeking</Label>
            <Input id="reverseDate" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={confirmReversal}
          >
            Tegenboeking bevestigen
          </Button>
          <Button type="button" variant="link" onClick={() => setReversing(null)}>Annuleren</Button>
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}
