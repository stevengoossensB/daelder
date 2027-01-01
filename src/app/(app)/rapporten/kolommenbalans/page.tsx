import type { Metadata } from 'next';
import Link from 'next/link';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { getTrialBalance } from '@/services/reports';
import { FilterForm, LedgerViewField, LedgerViewNote, Money, ReportHeader, YearSelect, formatDateNl, ledgerViewParam, parseLedgerView, parseYear, qs } from '../shared';

export const metadata: Metadata = { title: 'Kolommenbalans' };

export default async function TrialBalancePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const view = parseLedgerView(sp);
  const tb = await getTrialBalance(ctx, { year, view });
  const earlier = tb.earlierYearsResult;
  const sum = (f: (i: NonNullable<typeof earlier>) => number) => [...tb.items, ...(earlier ? [earlier] : [])].reduce((a, i) => a + f(i), 0);
  const mid = '@max-xl/main:hidden';
  return (
    <div className="max-w-6xl">
      <ReportHeader title={`Kolommenbalans, ${year}`} description={`Van ${formatDateNl(tb.period.from)} tot en met ${formatDateNl(tb.period.to)}. Bedragen in EUR.`}>
        <FilterForm>
          <YearSelect year={year} />
          <LedgerViewField view={view} />
        </FilterForm>
      </ReportHeader>
      <LedgerViewNote view={view} closingEntries={tb.closingEntries} otherHref={`/rapporten/kolommenbalans${qs({ jaar: year, weergave: view === 'as_booked' ? undefined : 'geboekt' })}`}>
        {earlier && 'Het resultaat van eerdere jaren die nog niet waren afgesloten staat op een eigen regel. '}
      </LedgerViewNote>
      <Table data-testid="trial-balance">
        <TableHeader>
          <TableRow>
            <TableHead>Rekening</TableHead>
            <TableHead className={`text-right ${mid}`}>Beginsaldo</TableHead>
            <TableHead className={`text-right ${mid}`}>Debet</TableHead>
            <TableHead className={`text-right ${mid}`}>Credit</TableHead>
            <TableHead className="text-right">Eindsaldo</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tb.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                Geen boekingen.
              </TableCell>
            </TableRow>
          )}
          {tb.items.map((i) => (
            <TableRow key={i.accountId}>
              <TableCell className="whitespace-normal">
                <Link className="underline-offset-4 hover:underline" href={`/rapporten/grootboekkaart${qs({ rekening: i.accountId, jaar: year, weergave: ledgerViewParam(view) })}`}>
                  {i.code} {i.name}
                </Link>
              </TableCell>
              <TableCell className={`text-right ${mid}`}><Money cents={i.openingBalanceCents} bare /></TableCell>
              <TableCell className={`text-right ${mid}`}><Money cents={i.debitCents} bare /></TableCell>
              <TableCell className={`text-right ${mid}`}><Money cents={i.creditCents} bare /></TableCell>
              <TableCell className="text-right"><Money cents={i.closingBalanceCents} bare /></TableCell>
            </TableRow>
          ))}
          {earlier && (
            <TableRow data-testid="tb-earlier-years">
              <TableCell className="whitespace-normal">Resultaat eerdere jaren (nog niet afgesloten)</TableCell>
              <TableCell className={`text-right ${mid}`}><Money cents={earlier.openingBalanceCents} bare /></TableCell>
              <TableCell className={`text-right ${mid}`}><Money cents={earlier.debitCents} bare /></TableCell>
              <TableCell className={`text-right ${mid}`}><Money cents={earlier.creditCents} bare /></TableCell>
              <TableCell className="text-right"><Money cents={earlier.closingBalanceCents} bare /></TableCell>
            </TableRow>
          )}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell>Totaal</TableCell>
            <TableCell className={`text-right ${mid}`}><Money cents={sum((i) => i.openingBalanceCents)} bare /></TableCell>
            <TableCell className={`text-right ${mid}`} data-testid="tb-debit"><Money cents={sum((i) => i.debitCents)} bare /></TableCell>
            <TableCell className={`text-right ${mid}`} data-testid="tb-credit"><Money cents={sum((i) => i.creditCents)} bare /></TableCell>
            <TableCell className="text-right"><Money cents={sum((i) => i.closingBalanceCents)} bare /></TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}
