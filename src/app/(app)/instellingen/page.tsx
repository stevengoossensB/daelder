import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { getCarVat } from '@/services/belgium/car-vat';
import { getInvoiceNumbering } from '@/services/sales-invoices';
import { getLogoDocumentId } from '@/services/settings';
import { isVatPeriodFixed } from '@/services/vat-period';
import { BackupStatus } from './backup-status';
import { CarVatForm } from './car-vat-form';
import { CompanyForm } from './company-form';
import { LogoForm } from './logo-form';
import { NumberingForm } from './numbering-form';

export const metadata: Metadata = { title: 'Instellingen' };

export default async function InstellingenPage() {
  const ctx = await requireSessionCtx();
  const [administration, numbering, logoId, vatPeriodFixed] = await Promise.all([getAdministration(ctx), getInvoiceNumbering(ctx), getLogoDocumentId(ctx), isVatPeriodFixed(ctx)]);
  const carVat = administration.bookkeepingCountry === 'BE' ? await getCarVat(ctx) : null;
  return (
    <div className="flex max-w-4xl flex-col">
      <PageHeader
        title="Instellingen"
        description="Bedrijfsgegevens, logo en factuurnummers."
        actions={
          <>
            <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/grootboekschema" />}>
              Grootboekschema
            </Button>
            {/* The XAF auditfile is Dutch; there is no import for a Belgian administration yet. */}
            {administration.bookkeepingCountry === 'NL' && (
              <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/import" />}>
                Boekhouding importeren
              </Button>
            )}
          </>
        }
      />
      <CompanyForm administration={administration} vatPeriodFixed={vatPeriodFixed} />
      <LogoForm hasLogo={logoId !== null} />
      <NumberingForm numbering={numbering} />
      {carVat && carVat.accounts.length > 0 && <CarVatForm carVat={carVat} />}
      <BackupStatus />
    </div>
  );
}
