import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { type LoanView, listLoans } from '@/services/belgium/loans';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { deleteLoanAction, loanYearEndAction, rescheduleLoanAction } from './actions';
import { LoanTerms, METHOD_LABELS } from './terms';

export const metadata: Metadata = { title: 'Leningen' };

const percent = (milli: number) => `${String(milli / 1000).replace('.', ',')}%`;
const STATUS = { nothing: 'Niets te boeken', open: 'Nog te boeken', draft: 'Concept bij Memoriaal', posted: 'Geboekt' } as const;

function Loan({ l, year }: { l: LoanView; year: number }) {
  const schedule = l.schedules.at(-1)!;
  return (
    <details className="border-b py-3" data-testid="loan" data-name={l.name}>
      <summary className="cursor-pointer">
        <span className="font-medium">{l.name}</span>{' '}
        <span className="text-sm text-muted-foreground">
          {l.lender}, nog <Money cents={l.remainingCents} /> af te lossen
        </span>{' '}
        {l.remainingCents === 0 && <Badge variant="secondary">Afgelost</Badge>}
        {l.scheduleDifferenceCents !== 0 && <Badge variant="destructive">Nieuw aflossingsplan nodig</Badge>}
      </summary>
      <div className="flex flex-col gap-4 py-3 text-sm">
        {l.scheduleDifferenceCents !== 0 && (
          <p data-testid="loan-difference">
            Volgens de boekingen is er nog <Money cents={l.remainingCents} /> af te lossen, volgens het aflossingsplan <Money cents={l.remainingCents - l.scheduleDifferenceCents} />. Maak hieronder een nieuw aflossingsplan.
          </p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted-foreground">Vanaf</dt><dd>{formatDateNl(l.startOn)}, <Money cents={l.principalCents} /></dd>
          <dt className="text-muted-foreground">Aflossing</dt><dd>{METHOD_LABELS[schedule.method]}{schedule.rateMilli !== null && `, ${percent(schedule.rateMilli)} per jaar`}{l.schedules.length > 1 && `, sinds ${formatDateNl(schedule.fromOn)}`}</dd>
          <dt className="text-muted-foreground">Rekeningen</dt><dd>{l.longAccount}; {l.shortAccount}</dd>
          <dt className="text-muted-foreground">Op 31 december {year}</dt>
          <dd>
            <Money cents={l.yearEnd.withinYearCents} /> vervalt binnen het jaar, <Money cents={l.yearEnd.overFiveYearsCents} /> na meer dan vijf jaar. Rente die nog bij {year} hoort: <Money cents={l.yearEnd.interestCents} />. {STATUS[l.yearEndStatus]}.
          </dd>
          {l.extraRepaidCents > 0 && <><dt className="text-muted-foreground">Extra afgelost</dt><dd><Money cents={l.extraRepaidCents} /></dd></>}
        </dl>
        <details open={l.instalments.length <= 24}>
          <summary className="cursor-pointer underline underline-offset-4">Aflossingsplan, {l.instalments.length === 1 ? '1 termijn' : `${l.instalments.length} termijnen`}</summary>
          <Table className="mt-2">
            <TableHeader><TableRow><TableHead>Vervaldag</TableHead><TableHead className="text-right">Kapitaal</TableHead><TableHead className="text-right">Rente</TableHead><TableHead className="text-right">Blijft over</TableHead><TableHead>Betaald</TableHead></TableRow></TableHeader>
            <TableBody>
              {l.instalments.map((i) => (
                <TableRow key={i.id} data-testid="instalment">
                  <TableCell>{formatDateNl(i.dueOn)}</TableCell>
                  <TableCell className="text-right"><Money cents={i.principalCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={i.interestCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={i.balanceCents} bare /></TableCell>
                  <TableCell>{i.paidOn ? formatDateNl(i.paidOn) : ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </details>
        {l.remainingCents > 0 && (
          <details>
            <summary className="cursor-pointer underline underline-offset-4">Nieuw aflossingsplan</summary>
            <ActionForm key={l.schedules.length} action={rescheduleLoanAction} needs="loan.reschedule" submit="Aflossingsplan bewaren" testId="reschedule-form" keepValues className="mt-3 flex max-w-xl flex-col gap-5">
              <p className="text-muted-foreground">Na een vervroegde aflossing of met een andere rentevoet. Wat al geboekt is, verandert niet.</p>
              <input type="hidden" name="id" value={l.id} />
              <Field label="Geldt vanaf" htmlFor={`${l.id}-from`}><Input id={`${l.id}-from`} name="fromOn" type="date" /></Field>
              <Field label="Nog af te lossen (optioneel)" htmlFor={`${l.id}-principal`} hint="Leeg: wat er volgens de boekingen dan nog open staat."><Input id={`${l.id}-principal`} name="principal" inputMode="decimal" className="text-right" /></Field>
              <LoanTerms id={l.id} />
            </ActionForm>
          </details>
        )}
        {l.canDelete && <ActionForm action={deleteLoanAction} needs="loan.delete" submit="Uit het register halen" variant="outline"><input type="hidden" name="id" value={l.id} /></ActionForm>}
      </div>
    </details>
  );
}

/** The register of loans: Belgium only (BE94). */
export default async function LeningenPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const v = await listLoans(ctx, { year });
  const open = v.items.filter((l) => l.yearEndStatus === 'open');
  return (
    <div className="max-w-5xl">
      <ReportHeader title={`Leningen, ${year}`} description="Leningen in euro met hun aflossingsplan. Een aflossing boek je bij Bank verwerken; de app splitst ze daar in kapitaal en rente. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {(await sessionCan('loan.create')) && <div className="mb-6"><Button nativeButton={false} render={<Link href="/rapporten/jaareinde/leningen/nieuw" />}>Lening toevoegen</Button></div>}
      <section className="mb-8 border-t border-rule" data-testid="loans">
        {v.items.length === 0 && <p className="py-4 text-sm text-muted-foreground">Nog geen leningen. Een lening in een andere munt hoort bij Vreemde valuta.</p>}
        {v.items.map((l) => <Loan key={l.id} l={l} year={year} />)}
      </section>
      {v.items.length > 0 && (
        <section className="mb-8 flex flex-col gap-3 border-t border-rule pt-4 text-sm" data-testid="loan-year-end">
          <h2 className="text-lg">Einde van {year}</h2>
          {v.items.some((l) => l.yearEndStatus === 'draft') && <Alert><AlertDescription>Er staan concepten klaar bij <Link className="underline underline-offset-4" href="/memoriaal">Memoriaal</Link>. Maak die van 31 december en die van 1 januari allebei definitief.</AlertDescription></Alert>}
          {open.length === 0 ? <p>Voor {year} is er niets meer klaar te zetten.</p> : <p>Wat binnen het jaar vervalt, gaat naar een eigen rekening, en de rente tot en met 31 december hoort bij {year}. Nog klaar te zetten voor: {open.map((l) => l.name).join(', ')}.</p>}
          {open.length > 0 && !v.yearClosed && <ActionForm action={loanYearEndAction} needs="loan.year_end" submit={`Concepten voor ${year} maken`} testId="loan-year-end-form"><input type="hidden" name="year" value={year} /></ActionForm>}
        </section>
      )}
      {v.comparison.length > 0 && (
        <section className="flex flex-col gap-3" data-testid="loan-comparison">
          <h2 className="text-lg">Register en grootboek op 31 december {year}</h2>
          <p className="text-sm text-muted-foreground">{v.comparison.every((c) => c.differenceCents === 0) ? 'Het register klopt met het grootboek.' : 'Er zijn verschillen. Voeg een ontbrekende lening toe, of kijk de boekingen op die rekening na.'}</p>
          <Table>
            <TableHeader><TableRow><TableHead>Rekening</TableHead><TableHead className="text-right">Register</TableHead><TableHead className="text-right">Grootboek</TableHead><TableHead className="text-right">Verschil</TableHead></TableRow></TableHeader>
            <TableBody>
              {v.comparison.map((c) => (
                <TableRow key={c.account}>
                  <TableCell className="whitespace-normal">{c.account}</TableCell>
                  <TableCell className="text-right"><Money cents={c.registerCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={c.ledgerCents} bare /></TableCell>
                  <TableCell className="text-right"><Money cents={c.differenceCents} bare /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
