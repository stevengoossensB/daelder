import type { Metadata } from 'next';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { dateParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { getLegalFormProfile } from '@/services/legal-form';
import { getBalanceSheet, todayInNetherlands } from '@/services/reports';
import { DateInput, FilterForm, Money, ReportHeader, formatDateNl } from '../shared';

export const metadata: Metadata = { title: 'Balans' };

type Rows = { accountId: string; code: string; name: string; amountCents: number }[];

function Side({ title, rows, total, testId, extra, closes }: { title: string; rows: Rows; total: number; testId: string; extra?: React.ReactNode; closes?: boolean }) {
  const totalRow = (
    <TableRow className="font-semibold">
      <TableCell>Totaal {title.toLowerCase()}</TableCell>
      <TableCell className="text-right" data-testid={testId}>
        <Money cents={total} bare />
      </TableCell>
    </TableRow>
  );
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="condensed text-lg font-semibold text-foreground">{title}</TableHead>
          <TableHead className="w-36 text-right">Bedrag</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 && !extra && (
          <TableRow>
            <TableCell colSpan={2} className="text-muted-foreground">
              Geen saldi.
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
        {extra}
        {!closes && totalRow}
      </TableBody>
      {closes && <TableFooter>{totalRow}</TableFooter>}
    </Table>
  );
}

export default async function BalansPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const date = dateParam(sp, 'datum') ?? todayInNetherlands();
  const [b, { words }] = await Promise.all([getBalanceSheet(ctx, { date }), getLegalFormProfile(ctx)]);
  const resultRows = (
    <>
      {b.currentYearResultCents !== 0 || b.priorYearsResultCents === 0 ? (
        <TableRow data-testid="balance-current-result">
          <TableCell className="whitespace-normal">Resultaat lopend boekjaar</TableCell>
          <TableCell className="text-right">
            <Money cents={b.currentYearResultCents} bare />
          </TableCell>
        </TableRow>
      ) : null}
      {b.priorYearsResultCents !== 0 && (
        <TableRow data-testid="balance-prior-result">
          <TableCell className="whitespace-normal">Resultaat eerdere jaren (nog niet afgesloten)</TableCell>
          <TableCell className="text-right">
            <Money cents={b.priorYearsResultCents} bare />
          </TableCell>
        </TableRow>
      )}
    </>
  );
  return (
    <div className="max-w-6xl">
      <ReportHeader title={`Balans per ${formatDateNl(b.date)}`} description="Bedragen in EUR.">
        <FilterForm>
          <DateInput label="Peildatum" name="datum" value={b.date} />
        </FilterForm>
      </ReportHeader>
      {b.balanced ? (
        <p className="mb-4 text-sm font-medium text-success" data-testid="balance-status" role="status">
          De balans is in evenwicht.
        </p>
      ) : (
        <Alert variant="destructive" className="mb-4" data-testid="balance-warning">
          <AlertTitle>De balans is niet in evenwicht</AlertTitle>
          <AlertDescription>
            Activa en passiva verschillen <Money cents={b.assetsCents - b.liabilitiesAndEquityCents} />. Dat hoort niet te kunnen; neem contact op voordat je verder boekt.
          </AlertDescription>
        </Alert>
      )}
      {b.beforeAppropriation && (
        <p className="mb-4 text-sm" data-testid="balance-before-appropriation">
          Deze balans is van voor de resultaatbestemming.
        </p>
      )}
      <div className="grid items-start gap-x-10 gap-y-8 @2xl/main:grid-cols-2">
        <Side title="Activa" rows={b.assets} total={b.assetsCents} testId="balance-assets" closes />
        <div className="flex flex-col gap-6">
          <Side title="Schulden" rows={b.liabilities} total={b.liabilitiesCents} testId="balance-liabilities" />
          <Side title={words.equity} rows={b.equity} total={b.equityCents + b.resultCents} testId="balance-equity" extra={resultRows} />
          <Table>
            <TableFooter>
              <TableRow>
                <TableCell>Totaal passiva</TableCell>
                <TableCell className="w-36 text-right">
                  <span data-testid="balance-passiva">
                    <Money cents={b.liabilitiesAndEquityCents} bare />
                  </span>
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      </div>
    </div>
  );
}
