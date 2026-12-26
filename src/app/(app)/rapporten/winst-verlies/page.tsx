import type { Metadata } from 'next';
import Link from 'next/link';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { getProfitAndLoss } from '@/services/reports';
import { FilterField, FilterForm, Money, ReportHeader, YearSelect, formatDateNl, param, parseYear } from '../shared';

export const metadata: Metadata = { title: 'Winst en verlies' };

export default async function WinstVerliesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const kw = param(sp, 'kwartaal');
  const quarter = kw && ['1', '2', '3', '4'].includes(kw) ? Number(kw) : null;
  const pl = await getProfitAndLoss(ctx, { year, ...(quarter ? { quarter } : {}) });
  const section = (title: string, rows: typeof pl.revenue, total: number, testId: string) => (
    <>
      <TableRow className="border-rule hover:bg-transparent">
        <TableCell colSpan={2} className="pt-6 font-semibold">
          {title}
        </TableCell>
      </TableRow>
      {rows.length === 0 && (
        <TableRow>
          <TableCell colSpan={2} className="text-muted-foreground">
            Geen boekingen.
          </TableCell>
        </TableRow>
      )}
      {rows.map((a) => (
        <TableRow key={a.accountId}>
          <TableCell className="whitespace-normal">
            {a.code} {a.name}
          </TableCell>
          <TableCell className="text-right">
            <Money cents={a.amountCents} bare />
          </TableCell>
        </TableRow>
      ))}
      <TableRow className="font-semibold">
        <TableCell>Totaal {title.toLowerCase()}</TableCell>
        <TableCell className="text-right" data-testid={testId}>
          <Money cents={total} bare />
        </TableCell>
      </TableRow>
    </>
  );
  return (
    <div className="max-w-3xl">
      <ReportHeader
        title={`Winst en verlies, ${quarter ? `kwartaal ${quarter} ` : ''}${year}`}
        description={`Van ${formatDateNl(pl.period.from)} tot en met ${formatDateNl(pl.period.to)}, op boekingsdatum. Bedragen in EUR.`}
      >
        <FilterForm>
          <YearSelect year={year} />
          <FilterField label="Periode" htmlFor="kwartaal">
            <NativeSelect id="kwartaal" name="kwartaal" defaultValue={quarter ? String(quarter) : 'jaar'} className="w-36">
              <option value="jaar">Heel jaar</option>
              <option value="1">Kwartaal 1</option>
              <option value="2">Kwartaal 2</option>
              <option value="3">Kwartaal 3</option>
              <option value="4">Kwartaal 4</option>
            </NativeSelect>
          </FilterField>
        </FilterForm>
      </ReportHeader>
      <Table data-testid="pl-table">
        <TableHeader>
          <TableRow>
            <TableHead>Rekening</TableHead>
            <TableHead className="text-right">Bedrag</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {section('Omzet', pl.revenue, pl.revenueTotalCents, 'pl-revenue')}
          {section('Kosten', pl.expenses, pl.expenseTotalCents, 'pl-expenses')}
        </TableBody>
        <TableFooter>
          {pl.resultBeforeTaxCents === undefined ? (
            <TableRow>
              <TableCell>{pl.resultCents < 0 ? 'Verlies' : 'Winst'}</TableCell>
              <TableCell className="text-right" data-testid="pl-result">
                <Money cents={pl.resultCents} bare />
              </TableCell>
            </TableRow>
          ) : (
            <>
              <TableRow>
                <TableCell>Resultaat voor belasting</TableCell>
                <TableCell className="text-right" data-testid="pl-before-tax">
                  <Money cents={pl.resultBeforeTaxCents} bare />
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Vennootschapsbelasting</TableCell>
                <TableCell className="text-right" data-testid="pl-tax">
                  <Money cents={pl.corporateIncomeTaxCents ?? 0} bare />
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Resultaat na belasting</TableCell>
                <TableCell className="text-right" data-testid="pl-result">
                  <Money cents={pl.resultCents} bare />
                </TableCell>
              </TableRow>
            </>
          )}
        </TableFooter>
      </Table>
      {pl.resultBeforeTaxCents !== undefined && (
        <p className="mt-3 text-sm text-muted-foreground">
          Daelder berekent de vennootschapsbelasting niet. Je boekt haar zelf via het{' '}
          <Link className="text-foreground underline underline-offset-4" href="/memoriaal/nieuw">
            memoriaal
          </Link>
          .
        </p>
      )}
    </div>
  );
}
