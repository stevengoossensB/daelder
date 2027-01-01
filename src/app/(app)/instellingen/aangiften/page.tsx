import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field, FieldSheet, PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { requireSessionCtx } from '@/lib/session';
import { getFilingContact } from '@/services/belgium/filing-contact';
import { getBookkeepingCountry } from '@/services/country';
import { SettingsSection } from '../section';
import { removeContact, saveContact } from './actions';

export const metadata: Metadata = { title: 'Contactpersoon voor aangiften' };

const WIDE = 'flex-[2_1_18rem]';
const SMALL = 'flex-[1_1_10rem]';

/** Who can be reached about the annual accounts and the VAT returns, often the accountant (BE120). */
export default async function FilingContactPage() {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const { contact } = await getFilingContact(ctx);
  const field = (name: Exclude<keyof NonNullable<typeof contact>, 'filesVat'>, label: string, className: string, type = 'text') => (
    <Field label={label} htmlFor={`contact-${name}`} className={className}><Input id={`contact-${name}`} name={name} type={type} defaultValue={contact?.[name] ?? ''} maxLength={200} /></Field>
  );
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Contactpersoon voor aangiften"
        description="Wie de Nationale Bank en de FOD Financiën kunnen bereiken over je jaarrekening en btw, meestal je boekhouder."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      <SettingsSection title="Gegevens" description="Ze gaan mee in het pakket voor de Nationale Bank. Die maakt ze niet openbaar.">
        <div className="flex flex-col gap-4">
          <ActionForm key={JSON.stringify(contact)} action={saveContact} needs="filing_contact.save" submit="Bewaren" testId="filing-contact-form" keepValues>
            <FieldSheet>
              {field('office', 'Kantoor of onderneming', WIDE)}
              {field('enterpriseNumber', 'Ondernemingsnummer', SMALL)}
              {field('firstName', 'Voornaam', SMALL)}
              {field('lastName', 'Naam', SMALL)}
              {field('position', 'Functie', SMALL)}
              {field('street', 'Straat', WIDE)}
              {field('number', 'Huisnummer', SMALL)}
              {field('postalCode', 'Postcode', SMALL)}
              {field('city', 'Gemeente', WIDE)}
              {field('email', 'E-mailadres', WIDE, 'email')}
              {field('phone', 'Telefoonnummer', SMALL, 'tel')}
            </FieldSheet>
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" name="filesVat" defaultChecked={contact?.filesVat ?? false} className="mt-1" />
              <span>Dit kantoor dient mijn btw-aangiften in Intervat in. Het komt dan als gevolmachtigde in de bestanden voor Intervat. Laat dit uit als je ze zelf indient.</span>
            </label>
          </ActionForm>
          {contact && <ActionForm action={removeContact} needs="filing_contact.save" submit="Contactpersoon weghalen" testId="filing-contact-remove" variant="outline" />}
        </div>
      </SettingsSection>
    </div>
  );
}
