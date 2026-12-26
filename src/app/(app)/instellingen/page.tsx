import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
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
  const [owner, mayImport, mayChangePartners, partners] = await Promise.all([sessionCan('administration.update'), sessionCan('ledger_file.upload'), sessionCan('partner.update'), listPartners(ctx)]);
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Instellingen"
        description="Bedrijfsgegevens, logo en factuurnummers."
        actions={
          <>
            {owner && (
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
            {/* The XAF auditfile is Dutch; there is no import for a Belgian administration yet. */}
            {administration.bookkeepingCountry === 'NL' && mayImport && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/import" />}>
                Boekhouding importeren
              </Button>
            )}
          </>
        }
      />
      {owner ? (
        <>
          <CompanyForm administration={administration} vatPeriodFixed={vatPeriodFixed} />
          <LogoForm hasLogo={logoId !== null} />
          <NumberingForm numbering={numbering} />
          {carVat && carVat.accounts.length > 0 && <CarVatForm carVat={carVat} />}
        </>
      ) : (
        <ReadOnlySettings administration={administration} hasLogo={logoId !== null} nextNumber={numbering.nextNumber} />
      )}
      {/* Only a vof or maatschap has partners. */}
      {partners.items.length > 0 && (mayChangePartners ? <PartnersForm partners={partners.items} /> : <ReadOnlyPartners partners={partners.items} />)}
      <BackupStatus />
    </div>
  );
}
