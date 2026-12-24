import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { getClientListing } from '@/services/belgium/reports';
import { getBookkeepingCountry } from '@/services/country';
import { todayInNetherlands as today } from '@/services/reports';
import { FilterForm, Money, ReportHeader, YearSelect, parseYear } from '../shared';
import { DownloadListing } from './download-listing';

export const metadata: Metadata = { title: 'Klantenlisting' };

export default async function KlantenlistingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  // Only Belgium has this listing.
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(sp);
  const listing = await getClientListing(ctx, { year });
  const ended = today() > `${year}-12-31`;
  return (
    <div className="max-w-5xl">
      <ReportHeader
        title={`Klantenlisting, ${year}`}
        description={`Belgische btw-plichtige klanten met meer dan 250 euro omzet zonder btw in ${year}. In te dienen tegen 31 maart ${year + 1}.`}
      >
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      {listing.invalidVatIds.length > 0 && (
        <Alert className="mb-4" data-testid="listing-invalid">
          <AlertDescription>
            Het btw-nummer klopt niet bij {listing.invalidVatIds.map((r) => r.name ?? r.vatId).join(', ')}. Pas het contact aan voor je het bestand maakt.
          </AlertDescription>
        </Alert>
      )}
      <Table data-testid="client-listing">
        <TableHeader>
          <TableRow>
            <TableHead>Btw-nummer</TableHead>
            <TableHead>Klant</TableHead>
            <TableHead className="text-right">Omzet</TableHead>
            <TableHead className="text-right">Btw</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {listing.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={4} className="whitespace-normal text-muted-foreground">
                Geen klanten voor de listing. Duid dat aan in de laatste btw-aangifte van het jaar.
              </TableCell>
            </TableRow>
          )}
          {listing.items.map((r) => (
            <TableRow key={r.vatId} data-testid="listing-row">
              <TableCell>{r.vatId}</TableCell>
              <TableCell className="whitespace-normal">
                {r.contactId ? (
                  <Link className="underline-offset-4 hover:underline" href={`/contacten/${r.contactId}`}>
                    {r.name ?? '-'}
                  </Link>
                ) : (
                  (r.name ?? '-')
                )}
              </TableCell>
              <TableCell className="text-right">
                <Money cents={r.turnoverCents} bare />
              </TableCell>
              <TableCell className="text-right">
                <Money cents={r.vatCents} bare />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        {listing.items.length > 0 && (
          <TableFooter>
            <TableRow>
              <TableCell colSpan={2}>Totaal</TableCell>
              <TableCell className="text-right">
                <Money cents={listing.turnoverCents} bare />
              </TableCell>
              <TableCell className="text-right">
                <Money cents={listing.vatCents} bare />
              </TableCell>
            </TableRow>
          </TableFooter>
        )}
      </Table>
      {listing.belowThreshold > 0 && (
        <p className="mt-3 text-sm text-muted-foreground">
          {listing.belowThreshold === 1 ? 'Eén klant blijft' : `${listing.belowThreshold} klanten blijven`} op of onder 250 euro en {listing.belowThreshold === 1 ? 'staat' : 'staan'} niet op de listing.
        </p>
      )}
      <DownloadListing year={year} disabled={!ended || listing.items.length === 0} hint={ended ? null : `Het bestand voor Intervat kun je maken als ${year} voorbij is.`} />
    </div>
  );
}
