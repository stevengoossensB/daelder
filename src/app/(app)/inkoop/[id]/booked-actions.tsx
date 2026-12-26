'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { privatePayment, reverseDocument, undoPrivatePayment } from '../actions';

export function BookedActions({ id, canPay, privatePaidLabel, partners, canUndoPayment, canReverse, defaultDate }: { id: string; canPay: boolean; privatePaidLabel: string; partners: { id: string; name: string }[]; canUndoPayment: boolean; canReverse: boolean; defaultDate: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(defaultDate);
  /** Which reversal is being asked for: of the document, or of its private payment. */
  const [reversing, setReversing] = useState<'document' | 'payment' | null>(null);
  const [pending, start] = useTransition();
  /** In a vof or maatschap the partner who paid is asked first. */
  const [asking, setAsking] = useState(false);
  const [partnerId, setPartnerId] = useState('');

  if (!canPay && !canUndoPayment && !canReverse) return null;

  function open(what: 'document' | 'payment') {
    setError(null);
    setReversing(what);
  }

  function pay(by?: string) {
    setError(null);
    start(async () => {
      const r = await privatePayment(id, by);
      if (!r.ok) return setError(r.error);
      setAsking(false);
      router.refresh();
    });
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
        {canPay && !asking && (
          <Button
            type="button"
            variant="link"
            className="px-0"
            disabled={pending}
            onClick={() => {
              if (partners.length === 0) return pay();
              setError(null);
              setAsking(true);
            }}
          >
            {privatePaidLabel}
          </Button>
        )}
        {canUndoPayment && !reversing && <Button type="button" variant="link" className="px-0 text-destructive" disabled={pending} onClick={() => open('payment')}>{privatePaidLabel} terugdraaien</Button>}
        {canReverse && !reversing && <Button type="button" variant="link" className="px-0 text-destructive" disabled={pending} onClick={() => open('document')}>Tegenboeken</Button>}
      </div>
      {canPay && asking && (
        <form
          className="flex flex-wrap items-end gap-2"
          data-testid="private-partner-form"
          onSubmit={(e) => {
            e.preventDefault();
            pay(partnerId);
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="privatePartner">{privatePaidLabel} door</Label>
            <NativeSelect id="privatePartner" autoFocus value={partnerId} onChange={(e) => setPartnerId(e.target.value)} className="w-56">
              <option value="">Kies een vennoot</option>
              {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </NativeSelect>
          </div>
          <Button type="submit" disabled={pending || !partnerId}>Vastleggen</Button>
          <Button type="button" variant="link" onClick={() => setAsking(false)}>Annuleren</Button>
        </form>
      )}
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
