'use client';

import { useState, useTransition } from 'react';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import type { VatPeriod } from '@/core/vat-period';
import type { ErrorDetail } from '@/lib/action';
import type { Administration } from '@/services/administration';
import { type CompanyValues, saveCompany } from './actions';
import { SettingsSection } from './section';

export function CompanyForm({ administration: a, vatPeriodFixed }: { administration: Administration; vatPeriodFixed: boolean }) {
  const belgian = a.bookkeepingCountry === 'BE';
  const [v, setV] = useState<CompanyValues>({
    name: a.name,
    legalName: a.legalName ?? '',
    addressLine1: a.addressLine1 ?? '',
    addressLine2: a.addressLine2 ?? '',
    postalCode: a.postalCode ?? '',
    city: a.city ?? '',
    countryCode: a.countryCode,
    kvkNumber: a.kvkNumber ?? '',
    enterpriseNumber: a.enterpriseNumber ?? '',
    vatId: a.vatId ?? '',
    iban: a.iban ?? '',
    email: a.email ?? '',
    phone: a.phone ?? '',
    defaultPaymentTermDays: String(a.defaultPaymentTermDays),
    invoiceFooter: a.invoiceFooter ?? '',
    bookkeepingStartDate: a.bookkeepingStartDate ?? '',
  });
  const [vatPeriod, setVatPeriod] = useState<VatPeriod>(a.vatPeriod);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof CompanyValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await saveCompany({ ...v, ...(vatPeriod === a.vatPeriod ? {} : { vatPeriod }) });
      if (r.ok) setSaved('Bedrijfsgegevens opgeslagen.');
      else {
        setError(r.error);
        setDetails(r.details);
      }
    });
  }

  return (
    <SettingsSection title="Bedrijfsgegevens">
        <form onSubmit={submit} className="grid gap-4 @lg:grid-cols-2">
          <Field label="Naam" htmlFor="name"><Input id="name" value={v.name} onChange={set('name')} required /></Field>
          <Field label="Juridische naam" htmlFor="legalName"><Input id="legalName" value={v.legalName} onChange={set('legalName')} /></Field>
          <Field label="Adres" htmlFor="addressLine1"><Input id="addressLine1" value={v.addressLine1} onChange={set('addressLine1')} /></Field>
          <Field label="Adres (regel 2)" htmlFor="addressLine2"><Input id="addressLine2" value={v.addressLine2} onChange={set('addressLine2')} /></Field>
          <Field label="Postcode" htmlFor="postalCode"><Input id="postalCode" value={v.postalCode} onChange={set('postalCode')} /></Field>
          <Field label="Plaats" htmlFor="city"><Input id="city" value={v.city} onChange={set('city')} /></Field>
          <Field label="Land" htmlFor="countryCode" hint={`Code van 2 letters, bijvoorbeeld ${a.bookkeepingCountry}.`}><Input id="countryCode" value={v.countryCode} onChange={set('countryCode')} maxLength={2} /></Field>
          {belgian ? (
            <Field label="Ondernemingsnummer" htmlFor="enterpriseNumber"><Input id="enterpriseNumber" value={v.enterpriseNumber} onChange={set('enterpriseNumber')} inputMode="numeric" /></Field>
          ) : (
            <Field label="KVK-nummer" htmlFor="kvkNumber"><Input id="kvkNumber" value={v.kvkNumber} onChange={set('kvkNumber')} inputMode="numeric" /></Field>
          )}
          <Field label={belgian ? 'Btw-nummer' : 'Btw-id'} htmlFor="vatId"><Input id="vatId" value={v.vatId} onChange={set('vatId')} /></Field>
          <Field label="IBAN" htmlFor="iban"><Input id="iban" value={v.iban} onChange={set('iban')} /></Field>
          <Field label="E-mailadres" htmlFor="email"><Input id="email" type="email" value={v.email} onChange={set('email')} /></Field>
          <Field label="Telefoon" htmlFor="phone"><Input id="phone" value={v.phone} onChange={set('phone')} /></Field>
          <Field label="Betaaltermijn (dagen)" htmlFor="defaultPaymentTermDays"><Input id="defaultPaymentTermDays" value={v.defaultPaymentTermDays} onChange={set('defaultPaymentTermDays')} inputMode="numeric" /></Field>
          <Field label="Start van de boekhouding" htmlFor="bookkeepingStartDate" hint="Geldt voor nieuwe bankrekeningen: eerdere transacties worden bij het importeren overgeslagen."><Input id="bookkeepingStartDate" type="date" value={v.bookkeepingStartDate} onChange={set('bookkeepingStartDate')} className="dark:[color-scheme:dark]" /></Field>
          <Field
            label="Btw-aangifte"
            htmlFor="vatPeriod"
            hint={belgian ? undefined : vatPeriodFixed ? 'Deze keuze ligt vast, want er is al geboekt of een kwartaal afgesloten.' : 'Na de eerste boeking ligt deze keuze vast.'}
          >
            <NativeSelect id="vatPeriod" value={vatPeriod} onChange={(e) => setVatPeriod(e.target.value as VatPeriod)} disabled={vatPeriodFixed && !belgian}>
              <option value="quarter">Per kwartaal</option>
              {belgian ? <option value="month">Per maand</option> : <option value="none">Geen btw-aangifte</option>}
            </NativeSelect>
          </Field>
          <Field label="Factuurvoettekst" htmlFor="invoiceFooter" hint={a.legalForm === 'company' ? 'Een vennootschap vermeldt hier ook de ondernemingsrechtbank van haar zetel, bijvoorbeeld RPR Antwerpen, afdeling Turnhout.' : undefined} className="@lg:col-span-2"><Textarea id="invoiceFooter" value={v.invoiceFooter} onChange={set('invoiceFooter')} /></Field>
          <div className="flex flex-col gap-3 @lg:col-span-2">
            <FormError error={error} details={details} />
            <FormSuccess message={saved} />
            <div><Button type="submit" disabled={pending}>{pending ? 'Bezig met opslaan...' : 'Bedrijfsgegevens opslaan'}</Button></div>
          </div>
        </form>
    </SettingsSection>
  );
}
