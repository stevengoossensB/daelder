import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { getLegalFormProfile } from '@/services/legal-form';
import { getPartnerCapital } from '@/services/partners';
import { FilterForm, Money, ReportHeader, YearSelect, parseYear, qs } from '../shared';

export const metadata: Metadata = { title: 'Kapitaal per vennoot' };

const COLUMNS = [
  ['openingCents', 'Begin'],
  ['depositsCents', 'Stortingen'],
  ['withdrawalsCents', 'Opnamen'],
  ['incomeTaxCents', 'IB en Zvw'],
  ['otherCents', 'Overig'],
  ['profitShareCents', 'Winstaandeel'],
  ['closingCents', 'Eind'],
] as const;

export default async function VennotenPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  if (!(await getLegalFormProfile(ctx)).hasPartners) notFound();
  const year = parseYear(sp);
  const capital = await getPartnerCapital(ctx, { year });

  return (
    <div className="max-w-6xl">
      <ReportHeader title={`Kapitaal per vennoot, ${year}`} description="Van 1 januari tot en met 31 december. Wat het kapitaal verhoogt is positief. Bedragen in EUR.">
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      <Table data-testid="partner-capital">
        <TableHeader>
          <TableRow>
            <TableHead>Vennoot</TableHead>
            {COLUMNS.map(([key, title]) => (
              <TableHead key={key} className="text-right">{title}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {capital.partners.map((p) => (
            <TableRow key={p.partnerId}>
              <TableCell className="font-semibold whitespace-normal">
                {p.name} <span className="font-normal text-muted-foreground">({p.profitSharePercentage}%)</span>
              </TableCell>
              {COLUMNS.map(([key]) => (
                <TableCell key={key} className="text-right" data-testid={key}>
                  <Money cents={p[key]} bare />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Totaal</TableCell>
            {COLUMNS.map(([key]) => (
              <TableCell key={key} className="text-right" data-testid={`total-${key}`}>
                <Money cents={capital.totals[key]} bare />
              </TableCell>
            ))}
          </TableRow>
        </TableFooter>
      </Table>
      <p className="mt-4 max-w-2xl text-sm text-muted-foreground" data-testid="tax-profit-hint">
        Dit is het aandeel van elke vennoot in de boekhouding. De winst voor de inkomstenbelasting kan anders zijn, bijvoorbeeld als een vennoot eigen bedrijfsmiddelen buiten de vof heeft.
      </p>
      {!capital.yearClosed && (
        <section className="mt-8 flex max-w-2xl flex-col gap-2" data-testid="undivided-result">
          <h2 className="text-lg">Nog niet verdeeld resultaat</h2>
          <p>
            Tot en met {year}: <span className="font-semibold" data-testid="undivided-total"><Money cents={capital.undividedResultCents} /></span>. Voorstel op percentage; je verdeelt het bij het{' '}
            <Link className="underline underline-offset-4" href={`/rapporten/periodes${qs({ jaar: year })}`}>
              afsluiten van het jaar
            </Link>
            .
          </p>
          <dl className="border-t border-rule">
            {capital.partners.map((p) => (
              <div key={p.partnerId} className="grid grid-cols-[1fr_auto] gap-x-4 border-b py-1">
                <dt className="min-w-0 wrap-anywhere">{p.name}</dt>
                <dd className="text-right"><Money cents={p.proposedShareCents ?? 0} /></dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {capital.otherEquityCents !== 0 && (
        <p className="mt-4" data-testid="other-equity">
          Eigen vermogen dat niet op een rekening van een vennoot staat: <Money cents={capital.otherEquityCents} />
        </p>
      )}
    </div>
  );
}
