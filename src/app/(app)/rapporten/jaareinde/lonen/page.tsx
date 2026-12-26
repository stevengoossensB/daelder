import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PAYROLL_COSTS, PAYROLL_DEBTS, PAYROLL_LABELS } from '@/core/belgium/payroll';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type PayrollYear, getPayroll } from '@/services/belgium/payroll';
import { FilterForm, Money, ReportHeader, YearSelect, parseYear } from '../../shared';
import { explainAction, savePayrollAction, setNoWagesAction } from './actions';

export const metadata: Metadata = { title: 'Lonen' };

const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const FIELDS = [['staffGross', 'Brutoloon personeel', 'In geld, zonder voordelen van alle aard.'], ['directorGross', 'Bruto bestuurders', 'De bezoldiging van een bedrijfsleider, als ze op hetzelfde document staat.'], ['employer', 'Werkgeversbijdragen', undefined], ['employee', 'Werknemersbijdragen', 'De sociale bijdragen die van het loon afgaan.'], ['withholding', 'Bedrijfsvoorheffing', undefined], ['other', 'Andere inhoudingen', 'Bijvoorbeeld het werknemersdeel van maaltijdcheques.'], ['net', 'Nettoloon', undefined]] as const;
const period = (p: string) => (p.length === 4 ? `Heel ${p}` : `${MONTHS[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`);

function Comparison({ v, keys, paid }: { v: PayrollYear; keys: readonly string[]; paid: boolean }) {
  return (
    <section className="mt-8">
      <h2 className="mb-2 text-lg">{paid ? 'Documenten en betalingen' : 'Documenten en kosten'}</h2>
      <Table>
        <TableHeader><TableRow><TableHead>Rekening</TableHead>{paid && <TableHead className="text-right">Open bij het begin</TableHead>}<TableHead className="text-right">Documenten</TableHead><TableHead className="text-right">{paid ? 'Betaald' : 'Geboekt'}</TableHead><TableHead className="text-right">Verschil</TableHead></TableRow></TableHeader>
        <TableBody>
          {v.rows.filter((r) => keys.includes(r.key)).map((r) => (
            <TableRow key={r.key} data-testid={`payroll-${r.key}`}>
              <TableCell className="whitespace-normal">
                {r.key} {PAYROLL_LABELS[r.key]}
                {r.paidJanuaryCents !== 0 && r.differenceCents !== 0 && <p className="text-sm text-muted-foreground">In januari daarna betaald: <Money cents={r.paidJanuaryCents} /></p>}
                {r.explanation && <p className="text-sm text-muted-foreground">{r.explanation.name}: {r.explanation.text}</p>}
                {r.differenceCents !== 0 && (
                  <details className="text-sm">
                    <summary className="cursor-pointer underline underline-offset-4">{r.explanation ? 'Uitleg wijzigen' : 'Verschil uitleggen'}</summary>
                    <ActionForm action={explainAction} needs="payroll.explain" submit="Bewaren" variant="outline" keepValues className="mt-3 flex max-w-xl flex-col gap-4">
                      <input type="hidden" name="year" value={v.year} /><input type="hidden" name="key" value={r.key} /><input type="hidden" name="difference" value={r.differenceCents} />
                      <Field label="Wie legt dit uit" htmlFor={`name-${r.key}`}><Input id={`name-${r.key}`} name="name" maxLength={200} defaultValue={r.explanation?.name ?? ''} /></Field>
                      <Field label="Uitleg" htmlFor={`text-${r.key}`}><Input id={`text-${r.key}`} name="text" maxLength={1000} defaultValue={r.explanation?.text ?? ''} /></Field>
                    </ActionForm>
                  </details>
                )}
              </TableCell>
              {paid && <TableCell className="text-right"><Money cents={r.openingCents} bare /></TableCell>}
              <TableCell className="text-right"><Money cents={r.documentCents} bare /></TableCell>
              <TableCell className="text-right"><Money cents={r.bookedCents} bare /></TableCell>
              <TableCell className="text-right"><Money cents={r.differenceCents} bare /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

/** The payroll totals against the books and the bank (BE38). */
export default async function LonenPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getAdministration(ctx)).bookkeepingCountry !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const v = await getPayroll(ctx, { year });
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Lonen, ${year}`} description="Neem de totalen over van het sociaal secretariaat. De boeking volgt die documenten; wat niet overeenkomt met de boeken of de bank, leg je uit. Alleen totalen, geen gegevens per persoon. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      <Alert className="mb-4" data-testid="payroll-state"><AlertDescription>{v.done ? <p>Voor {year} is alles in orde.</p> : <ul className="list-disc pl-5">{v.todo.map((t) => <li key={t}>{t}</li>)}</ul>}</AlertDescription></Alert>
      {v.statements.length > 0 && (
        <Table>
          <TableHeader><TableRow><TableHead>Periode</TableHead><TableHead className="text-right">Bruto</TableHead><TableHead className="text-right">Werkgever</TableHead><TableHead className="text-right">Netto</TableHead><TableHead>Boeking</TableHead></TableRow></TableHeader>
          <TableBody>{v.statements.map((s) => <TableRow key={s.period}><TableCell>{period(s.period)}</TableCell><TableCell className="text-right"><Money cents={s.staffGrossCents + s.directorGrossCents} bare /></TableCell><TableCell className="text-right"><Money cents={s.employerCents} bare /></TableCell><TableCell className="text-right"><Money cents={s.netCents} bare /></TableCell><TableCell><Link className="underline underline-offset-4" href={`/memoriaal/${s.manualEntryId}`}>{s.status === 'draft' ? 'Concept' : 'Definitief'}</Link></TableCell></TableRow>)}</TableBody>
        </Table>
      )}
      {!v.noWages && (
        <details className="my-6 border-t border-rule pt-4" open={v.statements.length === 0}><summary className="cursor-pointer text-lg">Totalen invullen</summary>
          <ActionForm key={year} action={savePayrollAction} needs="payroll.save" submit="Boeking klaarzetten" testId="payroll-form" className="mt-4 flex max-w-2xl flex-col gap-5 text-sm">
            <input type="hidden" name="year" value={year} />
            <Field label="Periode" htmlFor="payroll-month" hint="Per maand of in één keer voor het hele jaar, niet allebei."><NativeSelect id="payroll-month" name="month" defaultValue=""><option value="">Heel {year}</option>{MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}</NativeSelect></Field>
            <div className="grid gap-5 @2xl/main:grid-cols-2">{FIELDS.map(([name, label, hint]) => <Field key={name} label={label} htmlFor={`payroll-${name}`} hint={hint}><Input id={`payroll-${name}`} name={name} inputMode="decimal" className="max-w-56 text-right" /></Field>)}</div>
          </ActionForm>
        </details>
      )}
      {v.statements.length === 0 && (
        <ActionForm key={String(v.noWages)} action={setNoWagesAction} needs="payroll.no_wages" submit={v.noWages ? `Er waren toch lonen in ${year}` : `Geen lonen in ${year}`} variant="outline" className="mb-6">
          <input type="hidden" name="year" value={year} /><input type="hidden" name="noWages" value={v.noWages ? 'no' : 'yes'} />
        </ActionForm>
      )}
      {(!v.noWages || !v.done) && <><Comparison v={v} keys={PAYROLL_COSTS} paid={false} /><Comparison v={v} keys={PAYROLL_DEBTS} paid /></>}
    </div>
  );
}
