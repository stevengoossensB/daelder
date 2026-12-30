import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { type CashForecast, DEFAULT_WEEKS, getCashForecast } from '@/services/cash-forecast';
import { FilterField, FilterForm, Money, ReportHeader, formatDateNl, param } from '../shared';
import { deleteExpectedAction, saveExpectedAction } from './actions';

export const metadata: Metadata = { title: 'Kasprognose' };

const CHOICES = [4, 8, 13, 26, 52];

type Item = CashForecast['items'][number];
const KINDS: Record<Item['kind'], string> = { sales_invoice: 'Verkoopfactuur', purchase_document: 'Inkoopfactuur', recurring_invoice: 'Terugkerende factuur', vat: 'Btw', loan: 'Lening', expected: 'Zelf toegevoegd' };
function hrefOf(i: Item): string | null {
  if (i.kind === 'sales_invoice') return `/verkoop/${i.id}`;
  if (i.kind === 'purchase_document') return `/inkoop/${i.id}`;
  if (i.kind === 'recurring_invoice') return `/verkoop/terugkerend/${i.id}`;
  if (i.kind === 'vat') return '/rapporten/btw';
  return i.kind === 'loan' ? '/rapporten/jaareinde/leningen' : null;
}

function every(months: number | null): string {
  if (months === null) return 'Een keer';
  return months === 1 ? 'Elke maand' : `Om de ${months} maanden`;
}

export default async function KasprognosePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const asked = Number(param(sp, 'weken'));
  const weeks = CHOICES.includes(asked) ? asked : DEFAULT_WEEKS;
  const f = await getCashForecast(ctx, { weeks });
  const editing = f.expected.find((e) => e.id === param(sp, 'bewerk'));
  return (
    <div className="max-w-4xl">
      <ReportHeader title="Kasprognose" description={`Wat er vanaf ${formatDateNl(f.date)} op de bank komt en eraf gaat, voor zover bekend. Er wordt niets geboekt. Bedragen in EUR.`}>
        <FilterForm testId="forecast-filter">
          <FilterField label="Weken" htmlFor="weken">
            <NativeSelect id="weken" name="weken" defaultValue={String(weeks)} className="w-24">{CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}</NativeSelect>
          </FilterField>
        </FilterForm>
      </ReportHeader>
      <p className="mb-6" data-testid="forecast-lowest">
        Laagste saldo aan het einde van een week: <strong><Money cents={f.lowest.cents} /></strong> op {formatDateNl(f.lowest.to)}.
      </p>
      <Table data-testid="forecast-weeks">
        <TableHeader>
          <TableRow><TableHead>Week</TableHead><TableHead className="text-right">Komt binnen</TableHead><TableHead className="text-right">Gaat eruit</TableHead><TableHead className="text-right">Saldo</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          <TableRow><TableCell className="whitespace-normal">Op de bank volgens de boeken, vandaag</TableCell><TableCell /><TableCell /><TableCell className="text-right" data-testid="forecast-opening"><Money cents={f.openingCents} bare /></TableCell></TableRow>
          {f.weeks.map((w) => (
            <TableRow key={w.from}>
              <TableCell className="whitespace-normal">{formatDateNl(w.from)} tot en met {formatDateNl(w.to)}</TableCell>
              <TableCell className="text-right"><Money cents={w.inCents} bare /></TableCell>
              <TableCell className="text-right"><Money cents={w.outCents} bare /></TableCell>
              <TableCell className="text-right"><Money cents={w.closingCents} bare /></TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow><TableCell colSpan={3}>Verwacht na {weeks} weken</TableCell><TableCell className="text-right" data-testid="forecast-closing"><Money cents={f.weeks.at(-1)!.closingCents} bare /></TableCell></TableRow>
        </TableFooter>
      </Table>

      <section className="mt-10">
        <h2 className="mb-3 text-lg">Wat de prognose niet weet</h2>
        <ul className="flex list-disc flex-col gap-1.5 border-t border-rule pt-4 pl-5 text-sm" data-testid="forecast-unknown">
          {f.unknown.map((u) => <li key={u.code + u.message}>{u.message}</li>)}
        </ul>
      </section>

      <section className="mt-10">
        <h2 className="mb-3 text-lg">Waaruit de prognose bestaat</h2>
        <Table data-testid="forecast-items">
          <TableHeader><TableRow><TableHead>Datum</TableHead><TableHead>Wat</TableHead><TableHead>Soort</TableHead><TableHead className="text-right">Bedrag</TableHead></TableRow></TableHeader>
          <TableBody>
            {f.items.length === 0 && <TableRow><TableCell colSpan={4} className="text-muted-foreground">Nog niets bekend.</TableCell></TableRow>}
            {f.items.map((i, n) => {
              const href = hrefOf(i);
              return (
                <TableRow key={n}>
                  <TableCell>{formatDateNl(i.countsOn)}</TableCell>
                  <TableCell className="whitespace-normal">
                    {href ? <Link className="underline-offset-4 hover:underline" href={href}>{i.label}</Link> : i.label}
                    {i.dueOn === null && <span className="text-muted-foreground"> (geen vervaldatum)</span>}
                    {i.dueOn !== null && i.dueOn < i.countsOn && <span className="text-muted-foreground"> (vervallen op {formatDateNl(i.dueOn)})</span>}
                  </TableCell>
                  <TableCell>{KINDS[i.kind]}</TableCell>
                  <TableCell className="text-right"><Money cents={i.amountCents} bare /></TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {f.laterCount > 0 && <p className="mt-3 text-sm text-muted-foreground">Bekende bedragen na deze weken: {f.laterCount}.</p>}
      </section>

      <section className="mt-10">
        <h2 className="mb-3 text-lg">Zelf toegevoegde bedragen</h2>
        {f.expected.length > 0 && (
          <Table className="mb-6" data-testid="expected-payments">
            <TableHeader><TableRow><TableHead>Omschrijving</TableHead><TableHead>Wanneer</TableHead><TableHead>Volgende keer</TableHead><TableHead className="text-right">Bedrag</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {f.expected.map((e) => (
                <TableRow key={e.id}>
                  <TableCell className="whitespace-normal"><Link className="underline underline-offset-4" href={`/rapporten/kasprognose?bewerk=${e.id}#bedrag`}>{e.description}</Link></TableCell>
                  <TableCell>{every(e.intervalMonths)}</TableCell>
                  <TableCell>{e.nextOn ? formatDateNl(e.nextOn) : 'Voorbij'}</TableCell>
                  <TableCell className="text-right"><Money cents={e.amountCents} bare /></TableCell>
                  <TableCell className="text-right"><ActionForm action={deleteExpectedAction} needs="expected_payment.delete" submit="Verwijderen" variant="outline"><input type="hidden" name="id" value={e.id} /></ActionForm></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <h3 className="mb-3 font-medium" id="bedrag">{editing ? 'Bedrag wijzigen' : 'Bedrag toevoegen'}</h3>
        <ActionForm key={editing?.id ?? 'new'} action={saveExpectedAction} needs="expected_payment.save" submit={editing ? 'Wijziging bewaren' : 'Toevoegen'} testId="expected-form" className="flex flex-col gap-5 border-t border-rule pt-5 text-sm">
          {editing && <input type="hidden" name="id" value={editing.id} />}
          <Field label="Omschrijving" htmlFor="expected-description" hint="Bijvoorbeeld lonen, huur of belasting. Niet wat al als factuur of lening in de app staat."><Input id="expected-description" name="description" maxLength={200} defaultValue={editing?.description} /></Field>
          <div className="grid gap-5 @2xl/main:grid-cols-2">
            <Field label="Richting" htmlFor="expected-direction">
              <NativeSelect id="expected-direction" name="direction" defaultValue={editing && editing.amountCents > 0 ? 'in' : 'out'}><option value="out">Gaat eruit</option><option value="in">Komt binnen</option></NativeSelect>
            </Field>
            <Field label="Bedrag" htmlFor="expected-amount"><Input id="expected-amount" name="amount" inputMode="decimal" className="text-right" defaultValue={editing ? formatEuro(Math.abs(editing.amountCents)).replace('EUR ', '') : ''} /></Field>
            <Field label="Datum" htmlFor="expected-first" hint="De eerste of enige keer."><Input id="expected-first" name="firstOn" type="date" defaultValue={editing?.firstOn} /></Field>
            <Field label="Terugkerend" htmlFor="expected-interval">
              <NativeSelect id="expected-interval" name="interval" defaultValue={editing?.intervalMonths ? String(editing.intervalMonths) : ''}>
                <option value="">Een keer</option>
                {[...new Set([1, 2, 3, 6, 12, ...(editing?.intervalMonths ? [editing.intervalMonths] : [])])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{every(n)}</option>)}
              </NativeSelect>
            </Field>
            <Field label="Tot en met (optioneel)" htmlFor="expected-end" hint="Alleen bij een bedrag dat terugkeert."><Input id="expected-end" name="endOn" type="date" defaultValue={editing?.endOn ?? ''} /></Field>
          </div>
        </ActionForm>
        {editing && <div className="mt-3"><Button variant="outline" nativeButton={false} render={<Link href="/rapporten/kasprognose" />}>Annuleren</Button></div>}
      </section>
    </div>
  );
}
