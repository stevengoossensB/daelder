import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { getCarVat } from '@/services/belgium/car-vat';
import { invoiceMailAvailable } from '@/services/invoice-mails';
import { listPartners } from '@/services/partners';
import { getRecordNumbering } from '@/services/record-numbers';
import { getInvoiceNumbering } from '@/services/sales-invoices';
import { getLogoDocumentId } from '@/services/settings';
import { isVatPeriodFixed } from '@/services/vat-period';
import { BackupStatus } from './backup-status';
import { CarVatForm } from './car-vat-form';
import { CompanyForm } from './company-form';
import { InvoiceForm } from './invoice-form';
import { LanguagesForm } from './languages-form';
import { LogoForm } from './logo-form';
import { NumberingForm } from './numbering-form';
import { PartnersForm } from './partners-form';
import { RecordNumbersForm } from './record-numbers-form';
import { ReadOnlyPartners, ReadOnlySettings } from './read-only-settings';

export const metadata: Metadata = { title: 'Instellingen' };

export default async function InstellingenPage() {
  const ctx = await requireSessionCtx();
  const [administration, numbering, recordNumbering, logoId, vatPeriodFixed] = await Promise.all([getAdministration(ctx), getInvoiceNumbering(ctx), getRecordNumbering(ctx), getLogoDocumentId(ctx), isVatPeriodFixed(ctx)]);
  const carVat = administration.bookkeepingCountry === 'BE' ? await getCarVat(ctx) : null;
  const [mayChange, mayRevoke, mayImport, mayChangePartners, mayChangeAi, mayChangeMail, mayMail, partners, mayFileContact] = await Promise.all([sessionCan('administration.update'), sessionCan('member.remove'), sessionCan('ledger_file.upload'), sessionCan('partner.update'), sessionCan('ai_settings.save'), sessionCan('mail_settings.save'), invoiceMailAvailable(ctx), listPartners(ctx), sessionCan('filing_contact.save')]);
  const frozen = administration.readOnlySince !== undefined;
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Instellingen"
        description="Bedrijfsgegevens, logo en nummering."
        actions={
          <ButtonGroup>
            {mayRevoke && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/personen" />}>
                Mensen met toegang
              </Button>
            )}
            <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/activiteit" />}>
              Wie deed wat
            </Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/grootboekschema" />}>
              Grootboekschema
            </Button>
            {administration.vatPeriod !== 'none' && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/btw-codes" />}>
                Btw-codes
              </Button>
            )}
            {mayChangeAi && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/ai" />}>
                AI-instellingen
              </Button>
            )}
            {mayChange && administration.bookkeepingCountry === 'BE' && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/peppol" />}>
                Peppol
              </Button>
            )}
            {mayFileContact && administration.bookkeepingCountry === 'BE' && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/aangiften" />}>
                Contactpersoon voor aangiften
              </Button>
            )}
            {mayChangeMail && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/e-mail" />}>
                E-mail
              </Button>
            )}
            {mayChange && mayMail && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/mailteksten" />}>
                Mailteksten
              </Button>
            )}
            {mayChange && mayMail && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/herinneringen" />}>
                Herinneringen
              </Button>
            )}
            {/* An auditfile (XAF) for a Dutch administration, past years from Expert/M for a Belgian one (BE57). */}
            {mayImport && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/import" />}>
                Boekhouding importeren
              </Button>
            )}
          </ButtonGroup>
        }
      />
      {mayChange ? (
        <>
          <CompanyForm administration={administration} vatPeriodFixed={vatPeriodFixed} />
          <InvoiceForm administration={administration} />
          <LanguagesForm administration={administration} />
          <LogoForm hasLogo={logoId !== null} />
          <NumberingForm numbering={numbering} />
          <RecordNumbersForm numbering={recordNumbering} />
          {carVat && carVat.accounts.length > 0 && <CarVatForm carVat={carVat} />}
        </>
      ) : (
        <ReadOnlySettings administration={administration} hasLogo={logoId !== null} nextNumber={numbering.nextNumber} recordNumbering={recordNumbering} frozen={frozen} />
      )}
      {/* Only a vof or maatschap has partners. */}
      {partners.items.length > 0 && (mayChangePartners ? <PartnersForm partners={partners.items} /> : <ReadOnlyPartners partners={partners.items} frozen={frozen} />)}
      <BackupStatus />
    </div>
  );
}
