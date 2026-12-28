'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type SellerDetailsValues, saveSellerDetails } from '../seller-details-actions';

export interface SellerDetailsProps {
  initial: SellerDetailsValues;
  withVat: boolean;
  belgian: boolean;
}

/**
 * The company details that are still missing for an invoice, asked where they are first needed. Not a form
 * of its own: it sits inside the form of the draft, which keeps its unsaved lines while this is saved.
 */
export function SellerDetails({ initial, withVat, belgian, onSaved }: SellerDetailsProps & { onSaved: () => void }) {
  const [v, setV] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  function save() {
    setError(null);
    setSaved(false);
    start(async () => {
      const r = await saveSellerDetails(v, withVat);
      if (!r.ok) return setError(r.error);
      // With everything there, the page leaves this section out.
      setSaved(true);
      onSaved();
    });
  }

  const input = (name: keyof SellerDetailsValues) => ({
    id: `seller-${name}`,
    value: v[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setV((p) => ({ ...p, [name]: e.target.value })),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      save();
    },
  });

  return (
    <section aria-labelledby="seller-details-heading" data-testid="seller-details" className="flex max-w-2xl flex-col gap-3">
      <div>
        <h2 id="seller-details-heading" className="text-lg font-semibold">Jouw gegevens op de factuur</h2>
        <p className="text-sm text-muted-foreground">Deze vul je één keer in. Je vindt ze later terug bij Instellingen.</p>
      </div>
      <FieldSheet className="text-sm">
        {belgian ? (
          <Field label="Ondernemingsnummer" htmlFor="seller-enterpriseNumber" className="flex-[1_1_10rem]"><Input {...input('enterpriseNumber')} inputMode="numeric" /></Field>
        ) : (
          <Field label="KVK-nummer" htmlFor="seller-kvkNumber" className="flex-[1_1_10rem]"><Input {...input('kvkNumber')} inputMode="numeric" /></Field>
        )}
        {withVat && <Field label={belgian ? 'Btw-nummer' : 'Btw-id'} htmlFor="seller-vatId" className="flex-[1_1_10rem]"><Input {...input('vatId')} /></Field>}
        <Field label="Adres" htmlFor="seller-addressLine1" className="w-full"><Input {...input('addressLine1')} maxLength={200} autoComplete="street-address" /></Field>
        <Field label="Postcode" htmlFor="seller-postalCode" className="flex-[1_1_8rem]"><Input {...input('postalCode')} maxLength={20} autoComplete="postal-code" /></Field>
        <Field label="Plaats" htmlFor="seller-city" className="flex-[3_1_20rem]"><Input {...input('city')} maxLength={100} autoComplete="address-level2" /></Field>
        <Field label="IBAN" htmlFor="seller-iban" className="flex-[1_1_16rem]"><Input {...input('iban')} /></Field>
        <Field label="E-mailadres" htmlFor="seller-email" className="flex-[1_1_16rem]"><Input {...input('email')} type="email" autoComplete="email" /></Field>
      </FieldSheet>
      <FormError error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={save} disabled={pending}>Gegevens opslaan</Button>
        <p role="status" className="text-sm text-muted-foreground">{saved ? 'Opgeslagen. Vul de rest ook in.' : ''}</p>
      </div>
    </section>
  );
}
