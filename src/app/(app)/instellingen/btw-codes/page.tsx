import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button, ButtonGroup } from '@/components/ui/button';
import { allVatCodes } from '@/lib/lookups';
import { type SearchParams, param } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { getVatPeriod } from '@/services/vat-period';
import { NewVatCodeForm } from './new-vat-code-form';
import { VatCodeTable } from './vat-code-table';

export const metadata: Metadata = { title: 'Btw-codes' };

export default async function BtwCodesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const withArchived = param(await searchParams, 'archief') === '1';
  const ctx = await requireSessionCtx();
  const back = <Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>;
  if ((await getVatPeriod(ctx)) === 'none') {
    return (
      <div className="flex max-w-3xl flex-col">
        <PageHeader title="Btw-codes" actions={back} />
        <p className="border-t border-rule pt-4" data-testid="no-vat-returns">Deze administratie doet geen btw-aangifte, dus er zijn geen btw-codes.</p>
      </div>
    );
  }
  const [codes, country] = await Promise.all([allVatCodes(ctx, withArchived), getBookkeepingCountry(ctx)]);
  const belgian = country === 'BE';
  return (
    <div className="flex max-w-5xl flex-col">
      <PageHeader
        title="Btw-codes"
        description={belgian ? 'Een btw-code bepaalt het tarief, de roosters in de btw-aangifte en de tekst op de factuur.' : 'Een btw-code bepaalt het tarief, de rubriek in de btw-aangifte en de tekst op de factuur.'}
        actions={
          <ButtonGroup>
            <Button variant="outline" nativeButton={false} render={<Link href={withArchived ? '/instellingen/btw-codes' : '/instellingen/btw-codes?archief=1'} />}>
              {withArchived ? 'Verberg gearchiveerde codes' : 'Toon gearchiveerde codes'}
            </Button>
            {back}
          </ButtonGroup>
        }
      />
      <div className="flex flex-col gap-6">
        {belgian ? <p className="text-sm text-muted-foreground" data-testid="no-new-vat-code">Nieuwe codes met Belgische roosters kun je hier nog niet maken. De codes hieronder dekken de gewone gevallen; naam, tekst op de factuur en archiveren kun je wel wijzigen.</p> : <NewVatCodeForm />}
        <VatCodeTable codes={codes} belgian={belgian} />
      </div>
    </div>
  );
}
