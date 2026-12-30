import { LANGUAGE_NAMES, languageChoices } from '@/core/invoice-language';
import type { RecordKind } from '@/core/record-number';
import type { RecordNumberingState } from '@/services/record-numbers';
import type { Administration } from '@/services/administration';
import type { Partner } from '@/services/partners';
import { SettingsSection } from './section';

/** The settings only an owner changes, to read: for everybody else, and for the owner too while the administration is read-only. */
export function ReadOnlySettings({ administration: a, hasLogo, nextNumber, recordNumbering, frozen }: { administration: Administration; hasLogo: boolean; nextNumber: string; recordNumbering: Record<RecordKind, RecordNumberingState>; frozen: boolean }) {
  const belgian = a.bookkeepingCountry === 'BE';
  const facts: [string, string | null][] = [
    ['Naam', a.name],
    ['Juridische naam', a.legalName],
    ['Adres', [a.addressLine1, a.addressLine2, [a.postalCode, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')],
    ['Land', a.countryCode],
    belgian ? ['Ondernemingsnummer', a.enterpriseNumber] : ['KVK-nummer', a.kvkNumber],
    [belgian ? 'Btw-nummer' : 'Btw-id', a.vatId],
    ['IBAN', a.iban],
    ['BIC', a.bic],
    ['Naam van de bank', a.bankName],
    ['E-mailadres', a.email],
    ['Telefoon', a.phone],
    ['Betaaltermijn', `${a.defaultPaymentTermDays} dagen`],
    ['Btw-aangifte', a.vatPeriod === 'quarter' ? 'Per kwartaal' : a.vatPeriod === 'month' ? 'Per maand' : 'Geen btw-aangifte'],
    ['Factuurvoettekst', a.invoiceFooter],
    ...(a.invoiceLanguages.length > 0 ? [['Talen voor facturen', languageChoices(a.invoiceLanguages).map((l) => LANGUAGE_NAMES[l]).join(', ')] satisfies [string, string]] : []),
    ...a.invoiceLanguages.map((l): [string, string | null] => [`${LANGUAGE_NAMES[l]}: voettekst`, a.invoiceFooters[l] ?? null]),
    ['Betaallink', a.paymentLink],
    ['QR-code op facturen', a.paymentQr ? 'Aan' : 'Uit'],
    ['Klantnummer op facturen', a.customerNumberOnInvoice ? 'Aan' : 'Uit'],
    ['Volgend factuurnummer', nextNumber],
    ['Volgend klantnummer', recordNumbering.customer.nextNumber],
    ['Volgend productnummer', recordNumbering.product.nextNumber],
    ['Logo', hasLogo ? 'Ingesteld' : 'Niet ingesteld'],
  ];
  return (
    <SettingsSection title="Bedrijfsgegevens" description={frozen ? undefined : 'Alleen een eigenaar kan deze gegevens, het logo en de nummering wijzigen.'}>
      <dl className="border-t border-rule" data-testid="company-facts">
        {facts.map(([label, value]) => (
          <div key={label} className="grid gap-x-4 border-b py-2 @lg:grid-cols-[12rem_1fr]">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="min-w-0 whitespace-pre-line wrap-anywhere">{value || '-'}</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  );
}

export function ReadOnlyPartners({ partners, frozen }: { partners: Partner[]; frozen: boolean }) {
  return (
    <SettingsSection title="Vennoten" description={frozen ? undefined : 'Alleen een eigenaar kan de vennoten en hun aandeel in het resultaat wijzigen.'}>
      <dl className="border-t border-rule" data-testid="partner-facts">
        {partners.map((p) => (
          <div key={p.id} className="grid grid-cols-[1fr_auto] gap-x-4 border-b py-2">
            <dt className="min-w-0 wrap-anywhere">{p.name}</dt>
            <dd className="tabular-nums">{p.profitSharePercentage}%</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  );
}
