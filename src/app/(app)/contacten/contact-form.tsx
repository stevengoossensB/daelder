'use client';

import Link from 'next/link';
import { useCan } from '@/components/access-provider';
import { ReadOnly } from '@/components/role-notice';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { type BookkeepingCountry } from '@/core/countries';
import { type ExtraLanguage, type InvoiceLanguage, LANGUAGE_NAMES, languageChoices } from '@/core/invoice-language';
import type { ErrorDetail } from '@/lib/action';
import { codeLabel, selectableCodes } from '@/lib/vat-code-form';
import type { Contact } from '@/services/contacts';
import type { VatCode } from '@/services/vat-codes';
import type { VatIdStatus } from '@/services/vat-id-checks';
import { type ContactValues, saveContact, setContactArchived } from './actions';
import { VatIdCheck } from './vat-id-check';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-t border-rule pt-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </div>
  );
}

export function ContactForm({ contact, vatCodes, country, withVat, numbered, languagesOn, vatIdStatus }: { contact?: Contact; vatIdStatus?: VatIdStatus; vatCodes: VatCode[]; country: BookkeepingCountry; withVat: boolean; /** New customers get a number by themselves. */ numbered: boolean; /** Next to Dutch. */ languagesOn: ExtraLanguage[] }) {
  const [v, setV] = useState<ContactValues>({
    companyName: contact?.companyName ?? '',
    isCustomer: contact?.isCustomer ?? true,
    isSupplier: contact?.isSupplier ?? false,
    attention: contact?.attention ?? '',
    addressLine1: contact?.addressLine1 ?? '',
    addressLine2: contact?.addressLine2 ?? '',
    postalCode: contact?.postalCode ?? '',
    city: contact?.city ?? '',
    countryCode: contact?.countryCode ?? country,
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    kvkNumber: contact?.kvkNumber ?? '',
    enterpriseNumber: contact?.enterpriseNumber ?? '',
    vatId: contact?.vatId ?? '',
    paymentTermDays: contact?.paymentTermDays === null || contact?.paymentTermDays === undefined ? '' : String(contact.paymentTermDays),
    defaultSalesVatCodeId: contact?.defaultSalesVatCodeId ?? '',
    externalRef: contact?.externalRef ?? '',
    customerNumber: contact?.customerNumber ?? '',
    language: contact?.language ?? 'nl',
  });
  // The one this customer has stays in the list, also when it was turned off.
  const languages = languageChoices(languagesOn, contact?.language);
  const isOn = (l: InvoiceLanguage) => languageChoices(languagesOn).includes(l);
  const [isKnownCustomer, setIsKnownCustomer] = useState(contact?.isCustomer ?? false);
  const [savedVatId, setSavedVatId] = useState(contact?.vatId ?? null);
  const [archived, setArchived] = useState(contact?.archived ?? false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const canSave = useCan()(contact ? 'contact.update' : 'contact.create');
  const set = (k: keyof ContactValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((p) => ({ ...p, [k]: e.target.value }));
  const salesCodes = selectableCodes(vatCodes, contact?.defaultSalesVatCodeId).filter((c) => c.direction === 'sales');

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await saveContact(contact?.id ?? null, v);
      if (r && !r.ok) {
        setError(r.error);
        setDetails(r.details);
      } else if (r?.ok) {
        setSaved('Contact opgeslagen.');
        // Somebody who became a customer just got a number.
        setIsKnownCustomer(v.isCustomer);
        setSavedVatId(r.data.vatId);
        setV((p) => ({ ...p, customerNumber: r.data.customerNumber ?? '' }));
      }
    });
  }

  function toggleArchive() {
    if (!contact) return;
    setError(null);
    start(async () => {
      const r = await setContactArchived(contact.id, !archived);
      if (r.ok) setArchived(!archived);
      else setError(r.error);
    });
  }

  return (
    <form onSubmit={submit} className="flex max-w-3xl flex-col gap-8">
      <ReadOnly when={!canSave}>
      <Section title="Bedrijf">
        <FieldSheet>
          <Field label="Bedrijfsnaam" htmlFor="companyName" className="flex-[3_1_16rem]"><Input id="companyName" value={v.companyName} onChange={set('companyName')} required /></Field>
          {v.isCustomer && (
            <Field label="Klantnummer" htmlFor="customerNumber" className="flex-[1_1_9rem]" hint={numbered && !isKnownCustomer ? 'Leeg: het volgende nummer.' : undefined}>
              <Input id="customerNumber" value={v.customerNumber} onChange={set('customerNumber')} maxLength={30} />
            </Field>
          )}
        </FieldSheet>
        <div className="flex gap-6">
          <label className="flex min-h-10 items-center gap-2 text-sm" htmlFor="isCustomer">
            <Choice id="isCustomer" type="checkbox" className="size-4" checked={v.isCustomer} onChange={(e) => setV((p) => ({ ...p, isCustomer: e.target.checked }))} /> Klant
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm" htmlFor="isSupplier">
            <Choice id="isSupplier" type="checkbox" className="size-4" checked={v.isSupplier} onChange={(e) => setV((p) => ({ ...p, isSupplier: e.target.checked }))} /> Leverancier
          </label>
        </div>
        <FieldSheet>
          <Field label="T.a.v." htmlFor="attention" className="flex-[1_1_14rem]"><Input id="attention" value={v.attention} onChange={set('attention')} /></Field>
          <Field label="E-mailadres" htmlFor="email" className="flex-[1_1_14rem]"><Input id="email" value={v.email} onChange={set('email')} type="email" /></Field>
          <Field label="Telefoon" htmlFor="phone" className="flex-[1_1_12rem]"><Input id="phone" value={v.phone} onChange={set('phone')} /></Field>
        </FieldSheet>
      </Section>
      <Section title="Adresgegevens">
        <FieldSheet>
          <Field label="Adres" htmlFor="addressLine1" className="w-full"><Input id="addressLine1" value={v.addressLine1} onChange={set('addressLine1')} /></Field>
          <Field label="Adres (regel 2)" htmlFor="addressLine2" className="w-full"><Input id="addressLine2" value={v.addressLine2} onChange={set('addressLine2')} /></Field>
            <Field label="Postcode" htmlFor="postalCode" className="flex-[1_1_8rem]"><Input id="postalCode" value={v.postalCode} onChange={set('postalCode')} /></Field>
            <Field label="Plaats" htmlFor="city" className="flex-[2_1_12rem]"><Input id="city" value={v.city} onChange={set('city')} /></Field>
            <Field label="Land" htmlFor="countryCode" className="flex-[1_1_14rem]" hint={`Code van 2 letters, bijvoorbeeld ${country}.`}><Input id="countryCode" value={v.countryCode} onChange={set('countryCode')} maxLength={2} /></Field>
        </FieldSheet>
      </Section>
      <Section title="Registratie en facturen">
        <FieldSheet>
          {country === 'BE' ? (
            <Field label="Ondernemingsnummer" htmlFor="enterpriseNumber" className="flex-[1_1_11rem]"><Input id="enterpriseNumber" value={v.enterpriseNumber} onChange={set('enterpriseNumber')} inputMode="numeric" /></Field>
          ) : (
            <Field label="KVK-nummer" htmlFor="kvkNumber" className="flex-[1_1_11rem]"><Input id="kvkNumber" value={v.kvkNumber} onChange={set('kvkNumber')} inputMode="numeric" /></Field>
          )}
          <Field label={country === 'BE' ? 'Btw-nummer' : 'Btw-id'} htmlFor="vatId" className="flex-[1_1_12rem]"><Input id="vatId" value={v.vatId} onChange={set('vatId')} /></Field>
          <Field label="Eigen referentie" htmlFor="externalRef" className="flex-[1_1_12rem]"><Input id="externalRef" value={v.externalRef} onChange={set('externalRef')} /></Field>
          <Field label="Betaaltermijn (dagen)" htmlFor="paymentTermDays" className="flex-[1_1_14rem]" hint="Leeg: de betaaltermijn uit de instellingen."><Input id="paymentTermDays" value={v.paymentTermDays} onChange={set('paymentTermDays')} inputMode="numeric" /></Field>
          {languages.length > 1 && (
            <Field label="Taal van facturen" htmlFor="language" className="flex-[1_1_11rem]" hint={isOn(v.language) ? undefined : `${LANGUAGE_NAMES[v.language]} staat uit bij Instellingen. Nieuwe facturen zijn in het Nederlands.`}>
              <NativeSelect id="language" value={v.language} onChange={set('language')}>
                {languages.map((l) => <option key={l} value={l}>{LANGUAGE_NAMES[l]}{isOn(l) ? '' : ' (staat uit)'}</option>)}
              </NativeSelect>
            </Field>
          )}
          {withVat && (
            <Field label="Standaard btw-code verkoop" htmlFor="defaultSalesVatCodeId" className="flex-[1_1_14rem]">
              <NativeSelect id="defaultSalesVatCodeId" value={v.defaultSalesVatCodeId} onChange={set('defaultSalesVatCodeId')}>
                <option value="">Geen</option>
                {salesCodes.map((c) => <option key={c.id} value={c.id}>{codeLabel(c)}</option>)}
              </NativeSelect>
            </Field>
          )}
        </FieldSheet>
        {contact && vatIdStatus && (
          <VatIdCheck contactId={contact.id} initial={vatIdStatus} savedVatId={savedVatId} changed={v.vatId.replace(/[\s.]/g, '').toUpperCase() !== (savedVatId ?? '')} onTake={(found) => {
            setV((p) => ({ ...p, ...found }));
            setSaved(null);
          }} />
        )}
      </Section>
      </ReadOnly>
      <div className="flex flex-col gap-3 border-t border-rule pt-5">
        <FormError error={error} details={details} />
        <FormSuccess message={saved} />
        <div className="flex flex-wrap items-center gap-2.5">
          {canSave && <Button type="submit" disabled={pending}>{contact ? 'Contact opslaan' : 'Contact aanmaken'}</Button>}
          {contact && canSave && <Button type="button" variant="outline" disabled={pending} onClick={toggleArchive}>{archived ? 'Herstellen' : 'Archiveren'}</Button>}
          <Button variant="link" className="px-0" nativeButton={false} render={<Link href="/contacten" />}>Terug naar contacten</Button>
        </div>
        {archived && <p className="text-sm text-muted-foreground">Dit contact is gearchiveerd.</p>}
      </div>
    </form>
  );
}
