import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { getInvoiceNumbering } from '@/services/sales-invoices';
import { getLogoDocumentId } from '@/services/settings';
import { CompanyForm } from './company-form';
import { LogoForm } from './logo-form';
import { NumberingForm } from './numbering-form';

export const metadata: Metadata = { title: 'Instellingen' };

export default async function InstellingenPage() {
  const ctx = await requireSessionCtx();
  const [administration, numbering, logoId] = await Promise.all([getAdministration(ctx), getInvoiceNumbering(ctx), getLogoDocumentId(ctx)]);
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
          </>
        }
      />
      <CompanyForm administration={administration} />
      <LogoForm hasLogo={logoId !== null} />
      <NumberingForm numbering={numbering} />
      <p className="border-t border-rule py-4 text-sm text-muted-foreground">
        Dossio is de Belgische versie van{' '}
        <a className="underline underline-offset-4" href="https://github.com/JelmerIJff/daelder">
          Daelder
        </a>{' '}
        van Jelmer IJff. Beide zijn vrije software onder de AGPL-3.0; de{' '}
        <a className="underline underline-offset-4" href="https://github.com/stevengoossensb/dossio">
          broncode van Dossio
        </a>{' '}
        staat op GitHub.
      </p>
    </div>
  );
}
