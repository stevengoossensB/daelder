import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { type TurnoverCheckView, getTurnoverCheck } from '@/services/belgium/turnover-check';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear, sourceHref } from '../../shared';

export const metadata: Metadata = { title: 'Omzet en btw-aangiften' };

const HELP: Record<TurnoverCheckView['groups'][number]['reason'], string> = {
  in_other_return: 'Geboekt in dit jaar, maar de btw-datum valt in een ander jaar.',
  from_other_year: 'De btw-datum valt in dit jaar, maar de omzet is in een ander jaar geboekt.',
  accrual: 'Omzet die je naar het vorige of het volgende jaar hebt verschoven. De btw verschuift niet mee.',
  asset_sale: 'De boeking in het activaregister haalt de verkoopprijs uit de omzet. De verkoop zelf staat wel in de aangifte.',
  outside_return: 'Deze btw-codes komen in geen rooster van de aangifte.',
  other_income: 'Staat in de aangifte en in de boeken, maar niet bij de omzet. Bijvoorbeeld de verkoop van een investering, of doorgerekende kosten.',
  balance_account: 'Een verkoop met btw die niet in het resultaat komt. Dat klopt voor een voorschot; anders hoort de boeking op een omzetrekening.',
  no_vat_code: 'Deze omzet staat in geen aangifte. Kijk na of er een btw-code bij hoort.',
};

/** Where to see the booking: the document itself, or the journal of that day. */
const bookingHref = (i: TurnoverCheckView['groups'][number]['items'][number]) =>
  i.sourceType === 'sales_invoice' || i.sourceType === 'purchase_document' ? sourceHref(i.sourceType, i.sourceId)! : `/rapporten/journaal?van=${i.date}&tot=${i.date}&bron=${i.sourceType}`;

function Group({ g }: { g: TurnoverCheckView['groups'][number] }) {
  return (
    <section className="border-t border-rule py-5" data-testid="turnover-group" data-reason={g.reason}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg">{g.title}</h3>
        <Money cents={g.differenceCents} />
      </div>
      <p className="text-sm text-muted-foreground">
        {g.account}. {HELP[g.reason]}
      </p>
      <details className="mt-2 text-sm" open={!g.explained}>
        <summary className="cursor-pointer underline underline-offset-4">{g.itemCount === 1 ? '1 boeking' : `${g.itemCount} boekingen`}</summary>
        <Table className="mt-2">
          <TableHeader>
            <TableRow>
              <TableHead>Datum</TableHead>
              <TableHead>Btw-datum</TableHead>
              <TableHead>Omschrijving</TableHead>
              <TableHead className="text-right">Verschil</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {g.items.map((i) => (
              <TableRow key={i.entryId}>
                <TableCell>{formatDateNl(i.date)}</TableCell>
                <TableCell>{formatDateNl(i.vatDate)}</TableCell>
                <TableCell className="whitespace-normal">
                  <Link className="underline underline-offset-4" href={bookingHref(i)}>
                    {i.description}
                  </Link>
                </TableCell>
                <TableCell className="text-right">
                  <Money cents={i.differenceCents} bare />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {g.itemCount > g.items.length && <p className="mt-2 text-muted-foreground">Dit zijn de eerste {g.items.length}. De grootboekkaart van de rekening toont ze allemaal.</p>}
      </details>
    </section>
  );
}

/** Turnover in the books beside the VAT returns of a year (BE91). */
export default async function TurnoverCheckPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const v = await getTurnoverCheck(ctx, { year });
  const [open, explained] = [v.groups.filter((g) => !g.explained), v.groups.filter((g) => g.explained)];
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Omzet en btw-aangiften, ${year}`} description="De omzet in de boeken naast de omzet in de btw-aangiften van het jaar. Ze hoeven niet gelijk te zijn, maar elk verschil heeft een reden. Bedragen in EUR, zonder btw.">
        <FilterForm>
          <YearSelect year={year} />
        </FilterForm>
      </ReportHeader>
      {v.notices.length > 0 && (
        <Alert className="mb-4">
          <AlertDescription>
            {v.notices.map((n) => (
              <p key={n}>{n}</p>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {v.comparable && (
        <>
          <Table data-testid="turnover-table">
            <TableHeader>
              <TableRow>
                <TableHead>Periode</TableHead>
                <TableHead className="text-right">Boeken</TableHead>
                <TableHead className="text-right">Aangiften</TableHead>
                <TableHead className="text-right">Verschil</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {v.periods.map((p) => (
                <TableRow key={p.start}>
                  <TableCell className="whitespace-normal">
                    {p.label.replace(/^./, (c) => c.toUpperCase())}
                    {!p.closed && <span className="text-muted-foreground"> (nog open)</span>}
                  </TableCell>
                  <TableCell className="text-right"><Money cents={p.booksCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={p.returnsCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={p.booksCents - p.returnsCents} bare /></TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow data-testid="turnover-total">
                <TableCell>Heel het jaar</TableCell>
                <TableCell className="text-right"><Money cents={v.booksCents} bare /></TableCell>
                <TableCell className="text-right"><Money cents={v.returnsCents} bare /></TableCell>
                <TableCell className="text-right"><Money cents={v.differenceCents} bare /></TableCell>
              </TableRow>
            </TableFooter>
          </Table>
          <p className="mt-3 text-sm text-muted-foreground">Boeken: de rekeningen 70, op boekingsdatum. Aangiften: de roosters 00 tot en met 47 min de creditnota’s in 48 en 49, op btw-datum.</p>
          <p className="my-6" data-testid="turnover-state">
            {v.groups.length === 0 ? (
              'Er is geen verschil.'
            ) : open.length === 0 ? (
              'Het verschil is volledig verklaard.'
            ) : (
              <>
                Verklaard: <Money cents={v.explainedCents} />. Na te kijken: <Money cents={v.openCents} />. Klopt het toch, leg het dan uit bij{' '}
                <Link className="underline underline-offset-4" href={`/rapporten/jaarcontrole?jaar=${year}`}>
                  Jaarcontrole
                </Link>
                .
              </>
            )}
          </p>
          {open.length > 0 && <h2 className="mb-3 text-xl">Na te kijken</h2>}
          {open.map((g) => <Group key={`${g.reason}${g.account}`} g={g} />)}
          {explained.length > 0 && <h2 className="mt-4 mb-3 text-xl">Verklaard</h2>}
          {explained.map((g) => <Group key={`${g.reason}${g.account}`} g={g} />)}
        </>
      )}
    </div>
  );
}
