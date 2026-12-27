import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { getCarVat } from '@/services/belgium/car-vat';
import { listPartners } from '@/services/partners';
import { getInvoiceNumbering } from '@/services/sales-invoices';
import { getLogoDocumentId } from '@/services/settings';
import { isVatPeriodFixed } from '@/services/vat-period';
import { BackupStatus } from './backup-status';
import { CarVatForm } from './car-vat-form';
import { CompanyForm } from './company-form';
import { LogoForm } from './logo-form';
import { NumberingForm } from './numbering-form';
import { PartnersForm } from './partners-form';
import { ReadOnlyPartners, ReadOnlySettings } from './read-only-settings';

export const metadata: Metadata = { title: 'Instellingen' };

export default async function InstellingenPage() {
  const ctx = await requireSessionCtx();
  const [administration, numbering, logoId, vatPeriodFixed] = await Promise.all([getAdministration(ctx), getInvoiceNumbering(ctx), getLogoDocumentId(ctx), isVatPeriodFixed(ctx)]);
  const carVat = administration.bookkeepingCountry === 'BE' ? await getCarVat(ctx) : null;
  const [mayChange, mayRevoke, mayImport, mayChangePartners, mayChangeAi, partners] = await Promise.all([sessionCan('administration.update'), sessionCan('member.remove'), sessionCan('ledger_file.upload'), sessionCan('partner.update'), sessionCan('ai_settings.save'), listPartners(ctx)]);
  const frozen = administration.readOnlySince !== undefined;
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Instellingen"
        description="Bedrijfsgegevens, logo en factuurnummers."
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
            {mayChangeAi && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/ai" />}>
                AI-instellingen
              </Button>
            )}
            {/* The XAF auditfile is Dutch; there is no import for a Belgian administration yet. */}
            {administration.bookkeepingCountry === 'NL' && mayImport && (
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
          <LogoForm hasLogo={logoId !== null} />
          <NumberingForm numbering={numbering} />
          {carVat && carVat.accounts.length > 0 && <CarVatForm carVat={carVat} />}
        </>
      ) : (
        <ReadOnlySettings administration={administration} hasLogo={logoId !== null} nextNumber={numbering.nextNumber} frozen={frozen} />
      )}
      {/* Only a vof or maatschap has partners. */}
      {partners.items.length > 0 && (mayChangePartners ? <PartnersForm partners={partners.items} /> : <ReadOnlyPartners partners={partners.items} frozen={frozen} />)}
      <BackupStatus />
    </div>
  );
}
