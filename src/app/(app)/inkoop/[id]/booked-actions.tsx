'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { type AdvanceValues, privatePayment, reverseDocument, undoPrivatePayment } from '../actions';

/** The choice of a new person in the list. */
const NEW_PERSON = 'new';

interface Props {
  id: string;
  canPay: boolean;
  privatePaidLabel: string;
  partners: { id: string; name: string }[];
  /** In a stichting or vereniging: who can have paid in advance, the date of the document and whether it has VAT. Null elsewhere. */
  advance: { people: { id: string; name: string }[]; date: string; hasVat: boolean } | null;
  canUndoPayment: boolean;
  canReverse: boolean;
  defaultDate: string;
}

export function BookedActions({ id, canPay, privatePaidLabel, partners, advance, canUndoPayment, canReverse, defaultDate }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(defaultDate);
  /** Which reversal is being asked for: of the document, or of its private payment. */
  const [reversing, setReversing] = useState<'document' | 'payment' | null>(null);
  const [pending, start] = useTransition();
  /** In a vof or maatschap the partner who paid is asked first. */
  const [asking, setAsking] = useState(false);
  const [partnerId, setPartnerId] = useState('');
  /** In a stichting or vereniging the person and the date are asked first. */
  const [personId, setPersonId] = useState(advance?.people.length === 0 ? NEW_PERSON : '');
  const [personName, setPersonName] = useState('');
  const [paidOn, setPaidOn] = useState(advance?.date ?? '');

  if (!canPay && !canUndoPayment && !canReverse) return null;

  function open(what: 'document' | 'payment') {
    setError(null);
    setReversing(what);
  }

  function pay(by?: string, advanced?: AdvanceValues) {
    setError(null);
    start(async () => {
      const r = await privatePayment(id, by, advanced);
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
              if (partners.length === 0 && !advance) return pay();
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
      {canPay && asking && !advance && (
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
      {canPay && asking && advance && (
        <form
          className="flex flex-wrap items-end gap-2"
          data-testid="advance-form"
          onSubmit={(e) => {
            e.preventDefault();
            pay(undefined, personId === NEW_PERSON ? { newPersonName: personName, date: paidOn } : { contactId: personId, date: paidOn });
          }}
        >
          <div className="flex max-w-full flex-col gap-1.5">
            <Label htmlFor="advancePerson">Voorgeschoten door</Label>
            <NativeSelect id="advancePerson" autoFocus value={personId} onChange={(e) => setPersonId(e.target.value)} className="w-56">
              <option value="">Kies een persoon</option>
              <option value={NEW_PERSON}>Nieuwe persoon</option>
              {advance.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </NativeSelect>
          </div>
          {personId === NEW_PERSON && (
            <div className="flex max-w-full flex-col gap-1.5">
              <Label htmlFor="advanceName">Naam</Label>
              <Input id="advanceName" value={personName} maxLength={200} onChange={(e) => setPersonName(e.target.value)} className="w-56" />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="advanceDate">Datum</Label>
            <Input id="advanceDate" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          </div>
          <Button type="submit" disabled={pending || !paidOn || !personId || (personId === NEW_PERSON && !personName.trim())}>Vastleggen</Button>
          <Button type="button" variant="link" onClick={() => setAsking(false)}>Annuleren</Button>
          {advance.hasVat && (
            <p className="w-full max-w-2xl text-sm text-muted-foreground" data-testid="advance-vat-hint">
              De btw is alleen aftrekbaar als de organisatie de koper is, ook al betaalde iemand anders. Staat op een factuur boven EUR 100 de naam van deze persoon, boek het stuk dan zonder btw of vraag een nieuwe factuur op naam van de organisatie.
            </p>
          )}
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
