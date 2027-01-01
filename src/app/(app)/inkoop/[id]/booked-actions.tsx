'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonGroup } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { CORRECTION_LIMIT_TEXT, CorrectionQuestion } from '@/components/vat-correction';
import type { QuarterRef } from '@/services/vat-corrections';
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
  /** What reversing the document would do now (B242, B254): the proposed date, what to know first and the closed quarter it corrects. Null when it cannot be reversed here. */
  reversal: { date: string; notice: string | null; correctsQuarter: QuarterRef | null } | null;
  today: string;
}

export function BookedActions({ id, canPay, privatePaidLabel, partners, advance, canUndoPayment, reversal, today }: Props) {
  const canReverse = reversal !== null;
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  /** Which reversal is being asked for: of the document, or of its private payment. */
  const [reversing, setReversing] = useState<'document' | 'payment' | null>(null);
  /** The closed quarter that the reversal corrects, when the page did not say so before it was confirmed. */
  const [correction, setCorrection] = useState<QuarterRef | null>(null);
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
    setCorrection(null);
    setDate(what === 'document' && reversal ? reversal.date : today);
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

  /** What the page already says about a correction is confirmed with the button; anything else is asked first. */
  function confirmReversal(vatCorrection = false) {
    setError(null);
    setCorrection(null);
    start(async () => {
      if (reversing === 'document') {
        const r = await reverseDocument(id, date, vatCorrection || !!reversal?.correctsQuarter);
        if (!r || r.ok) return;
        if (r.vatCorrection) return setCorrection(r.vatCorrection);
        setError(r.error);
        // A quarter can have been closed or reopened since the page was loaded.
        router.refresh();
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
      {((canPay && !asking) || ((canUndoPayment || canReverse) && !reversing)) && (
        <div className="flex flex-wrap items-center gap-2.5">
          <ButtonGroup>
            {canPay && !asking && (
              <Button
                type="button"
                variant="outline"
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
            {canUndoPayment && !reversing && <Button type="button" variant="outline" disabled={pending} onClick={() => open('payment')}>{privatePaidLabel} terugdraaien</Button>}
            {canReverse && !reversing && <Button type="button" variant="outline" disabled={pending} onClick={() => open('document')}>Tegenboeken</Button>}
          </ButtonGroup>
        </div>
      )}
      {canPay && asking && !advance && (
        <form
          className="flex max-w-xl flex-col gap-3"
          data-testid="private-partner-form"
          onSubmit={(e) => {
            e.preventDefault();
            pay(partnerId);
          }}
        >
          <FieldSheet>
            <Field label={`${privatePaidLabel} door`} htmlFor="privatePartner" className="flex-[1_1_14rem]">
              <NativeSelect id="privatePartner" autoFocus value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
                <option value="">Kies een vennoot</option>
                {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </NativeSelect>
            </Field>
          </FieldSheet>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" disabled={pending || !partnerId}>Vastleggen</Button>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>Annuleren</Button>
          </div>
        </form>
      )}
      {canPay && asking && advance && (
        <form
          className="flex max-w-2xl flex-col gap-3"
          data-testid="advance-form"
          onSubmit={(e) => {
            e.preventDefault();
            pay(undefined, personId === NEW_PERSON ? { newPersonName: personName, date: paidOn } : { contactId: personId, date: paidOn });
          }}
        >
          <FieldSheet>
            <Field label="Voorgeschoten door" htmlFor="advancePerson" className="flex-[1_1_14rem]">
              <NativeSelect id="advancePerson" autoFocus value={personId} onChange={(e) => setPersonId(e.target.value)}>
                <option value="">Kies een persoon</option>
                <option value={NEW_PERSON}>Nieuwe persoon</option>
                {advance.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </NativeSelect>
            </Field>
            {personId === NEW_PERSON && (
              <Field label="Naam" htmlFor="advanceName" className="flex-[1_1_14rem]">
                <Input id="advanceName" value={personName} maxLength={200} onChange={(e) => setPersonName(e.target.value)} />
              </Field>
            )}
            <Field label="Datum" htmlFor="advanceDate" className="flex-[1_1_9rem]">
              <Input id="advanceDate" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
            </Field>
          </FieldSheet>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button type="submit" disabled={pending || !paidOn || !personId || (personId === NEW_PERSON && !personName.trim())}>Vastleggen</Button>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>Annuleren</Button>
          </div>
          {advance.hasVat && (
            <p className="text-sm text-muted-foreground" data-testid="advance-vat-hint">
              De btw is alleen aftrekbaar als de organisatie de koper is, ook al betaalde iemand anders. Staat op een factuur boven EUR 100 de naam van deze persoon, boek het stuk dan zonder btw of vraag een nieuwe factuur op naam van de organisatie.
            </p>
          )}
        </form>
      )}
      {reversing && (
        <div className="flex max-w-xl flex-col gap-3" data-testid={reversing === 'document' ? 'reverse-form' : 'reverse-private-form'}>
          {reversing === 'document' && reversal?.notice && (
            <Alert data-testid="reverse-notice">
              <AlertDescription>
                <p>{reversal.notice}</p>
                {reversal.correctsQuarter && <p>{CORRECTION_LIMIT_TEXT}</p>}
              </AlertDescription>
            </Alert>
          )}
          <FieldSheet className="max-w-xs">
            <Field label="Datum tegenboeking" htmlFor="reverseDate" className="w-full">
              <Input id="reverseDate" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          </FieldSheet>
          {correction ? (
            <CorrectionQuestion quarter={correction} kind="reversal" pending={pending} onConfirm={() => confirmReversal(true)} onCancel={() => setCorrection(null)} />
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="button" variant="destructive" disabled={pending} onClick={() => confirmReversal()}>Tegenboeking bevestigen</Button>
              <Button type="button" variant="outline" onClick={() => setReversing(null)}>Annuleren</Button>
            </div>
          )}
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}
