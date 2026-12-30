import type { Metadata } from 'next';
import Link from 'next/link';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx } from '@/lib/session';
import { getLegalFormProfile } from '@/services/legal-form';
import { getProfitAndLoss, todayInNetherlands } from '@/services/reports';
import { FilterField, FilterForm, Money, ReportHeader, YearSelect, formatDateNl, param, parseYear } from '../shared';

export async function generateMetadata(): Promise<Metadata> {
  const { words } = await getLegalFormProfile(await requireSessionCtx());
  return { title: words.result.title };
}

type ComparedRow = { accountId: string; code: string; name: string; amountCents: number; previousCents?: number };

export default async function WinstVerliesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const kw = param(sp, 'kwartaal');
  const quarter = kw && ['1', '2', '3', '4'].includes(kw) ? Number(kw) : null;
  const [pl, { words }] = await Promise.all([getProfitAndLoss(ctx, { year, ...(quarter ? { quarter } : {}), compare: true }), getLegalFormProfile(ctx)]);
  const { result } = words;
  const before = pl.comparison ?? null;
  const columns = before ? 4 : 2;
  /** The year before and the difference, when there was a bookkeeping then. */
  const compared = (now: number, then: number | undefined, testId?: string) =>
    before && (
      <>
        <TableCell className="text-right" data-testid={testId && `${testId}-before`}>
          <Money cents={then ?? 0} bare />
        </TableCell>
        <TableCell className="text-right">
          <Money cents={now - (then ?? 0)} bare />
        </TableCell>
      </>
    );
  const section = (title: string, rows: ComparedRow[], total: number, totalBefore: number | undefined, testId: string) => (
    <>
      <TableRow className="border-rule hover:bg-transparent">
        <TableCell colSpan={columns} className="pt-6 font-semibold">
          {title}
        </TableCell>
      </TableRow>
      {rows.length === 0 && (
        <TableRow>
          <TableCell colSpan={columns} className="text-muted-foreground">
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
          {compared(a.amountCents, a.previousCents)}
        </TableRow>
      ))}
      <TableRow className="font-semibold">
        <TableCell>Totaal {title.toLowerCase()}</TableCell>
        <TableCell className="text-right" data-testid={testId}>
          <Money cents={total} bare />
        </TableCell>
        {compared(total, totalBefore, testId)}
      </TableRow>
    </>
  );
  return (
    <div className="max-w-3xl">
      <ReportHeader
        title={`${result.title}, ${quarter ? `kwartaal ${quarter} ` : ''}${year}`}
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
            <TableHead className="text-right">{before ? year : 'Bedrag'}</TableHead>
            {before && (
              <>
                <TableHead className="text-right">{year - 1}</TableHead>
                <TableHead className="text-right">Verschil</TableHead>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {section(result.revenue, before?.revenue ?? pl.revenue, pl.revenueTotalCents, before?.revenueTotalCents, 'pl-revenue')}
          {section(result.expenses, before?.expenses ?? pl.expenses, pl.expenseTotalCents, before?.expenseTotalCents, 'pl-expenses')}
        </TableBody>
        <TableFooter>
          {pl.resultBeforeTaxCents === undefined ? (
            <TableRow>
              <TableCell>{pl.resultCents < 0 ? result.loss : result.profit}</TableCell>
              <TableCell className="text-right" data-testid="pl-result">
                <Money cents={pl.resultCents} bare />
              </TableCell>
              {compared(pl.resultCents, before?.resultCents, 'pl-result')}
            </TableRow>
          ) : (
            <>
              <TableRow>
                <TableCell>Resultaat voor belasting</TableCell>
                <TableCell className="text-right" data-testid="pl-before-tax">
                  <Money cents={pl.resultBeforeTaxCents} bare />
                </TableCell>
                {compared(pl.resultBeforeTaxCents, before?.resultBeforeTaxCents, 'pl-before-tax')}
              </TableRow>
              <TableRow>
                <TableCell>Vennootschapsbelasting</TableCell>
                <TableCell className="text-right" data-testid="pl-tax">
                  <Money cents={pl.corporateIncomeTaxCents ?? 0} bare />
                </TableCell>
                {compared(pl.corporateIncomeTaxCents ?? 0, before?.corporateIncomeTaxCents, 'pl-tax')}
              </TableRow>
              <TableRow>
                <TableCell>Resultaat na belasting</TableCell>
                <TableCell className="text-right" data-testid="pl-result">
                  <Money cents={pl.resultCents} bare />
                </TableCell>
                {compared(pl.resultCents, before?.resultCents, 'pl-result')}
              </TableRow>
            </>
          )}
        </TableFooter>
      </Table>
      {before && (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="pl-comparison">
          Vergeleken met {formatDateNl(before.period.from)} tot en met {formatDateNl(before.period.to)}.{!before.complete && ' De boekhouding begon pas tijdens die periode, dus die cijfers zijn niet volledig.'}
          {pl.period.to > todayInNetherlands() && ' De periode loopt nog; het vorige jaar staat er volledig.'}
        </p>
      )}
      {pl.allocation && (
        <>
          <Table className="mt-8" data-testid="pl-allocation">
            <TableHeader>
              <TableRow>
                <TableHead>Bestemming van het saldo</TableHead>
                <TableHead className="text-right">Bedrag</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[
                ...pl.allocation.accounts.map((a) => [`${a.code} ${a.name}`, a.amountCents] as const),
                ...(pl.allocation.pendingCents !== 0 ? [['Nog niet bestemd', pl.allocation.pendingCents] as const] : []),
                ...(pl.allocation.earlierYearsCents !== 0 ? [['Af: saldo van eerdere jaren', -pl.allocation.earlierYearsCents] as const] : []),
              ].map(([label, cents]) => (
                <TableRow key={label}>
                  <TableCell className="whitespace-normal">{label}</TableCell>
                  <TableCell className="text-right">
                    <Money cents={cents} bare />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>Totaal</TableCell>
                <TableCell className="text-right">
                  <Money cents={pl.resultCents} bare />
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
          <p className="mt-3 text-sm text-muted-foreground">
            Een min is een onttrekking. Verplaats geld tussen het vrije vermogen, een reserve en een fonds met een{' '}
            <Link className="text-foreground underline underline-offset-4" href="/memoriaal/nieuw">
              memoriaal
            </Link>
            , met een datum in dit jaar en voor je het jaar afsluit. Koos het bestuur het doel, dan is het een bestemmingsreserve. Koos een gever of subsidieverstrekker het, dan een bestemmingsfonds.
          </p>
          {pl.allocation.directCents !== 0 && (
            <p className="mt-3 text-sm" data-testid="pl-allocation-direct">
              Er is <Money cents={pl.allocation.directCents} /> rechtstreeks op het vermogen geboekt. Dat staat niet in deze staat. Is het een uitgave uit een reserve of fonds, boek die dan als last en haal het bedrag daarna met een memoriaal uit de reserve of het fonds.
            </p>
          )}
        </>
      )}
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
