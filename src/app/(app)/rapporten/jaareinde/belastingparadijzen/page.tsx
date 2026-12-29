import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LISTED_STATES_FIRST_YEAR } from '@/core/belgium/listed-states';
import { countryName } from '@/core/invoice-language';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type ListedStates, getListedStates } from '@/services/belgium/listed-states';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { addCountryAction, confirmCountryAction, removeCountryAction } from './actions';

export const metadata: Metadata = { title: 'Betalingen naar belastingparadijzen' };

const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';
const LISTS: Record<string, string> = { be: 'Belgische lijst', eu: 'EU-lijst', added: 'Zelf toegevoegd' };
const land = (code: string) => `${countryName('nl', code)} (${code})`;

function Payee({ payee: p, year }: { payee: ListedStates['payees'][number]; year: number }) {
  const from = [p.contactCountry && `relatie: ${land(p.contactCountry)}`, p.bankCountries.length > 0 && `rekening: ${p.bankCountries.map(land).join(', ')}`].filter(Boolean).join('; ');
  const suggested = p.confirmed?.country ?? [...p.bankCountries, p.contactCountry].find((c) => c && c !== 'BE') ?? '';
  return (
    <section className="border-t border-rule py-5" data-testid="payee">
      <h2 className="text-lg">{p.name}</h2>
      <p className="text-sm text-muted-foreground">
        {p.confirmed ? `Bevestigd land: ${land(p.confirmed.country)}.` : `Volgens de boeken: ${from || 'onbekend'}.`} Telt mee: <Money cents={p.countingCents} />
        {p.debtIncreaseCents > 0 && <>, waarvan <Money cents={p.debtIncreaseCents} /> gegroeide schuld</>}. {p.missing.join(' ')}
      </p>
      {p.countingCents > 0 && (p.confirmed?.nature || p.address) && <p className="mt-1 text-sm">{[p.confirmed?.nature, p.address].filter(Boolean).join('. ')}</p>}
      {p.payments.length > 0 && (
        <Table className="mt-3">
          <TableHeader><TableRow><TableHead>Datum</TableHead><TableHead>Omschrijving</TableHead><TableHead>Lijst</TableHead><TableHead className="text-right">Bedrag</TableHead></TableRow></TableHeader>
          <TableBody>{p.payments.map((x, i) => <TableRow key={i}><TableCell>{formatDateNl(x.date)}</TableCell><TableCell className="whitespace-normal">{x.description}</TableCell><TableCell>{x.lists.map((l) => LISTS[l] ?? l).join(', ') || 'Telt niet mee'}</TableCell><TableCell className="text-right"><Money cents={x.amountCents} bare /></TableCell></TableRow>)}</TableBody>
        </Table>
      )}
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer underline underline-offset-4">{p.confirmed ? 'Gegevens wijzigen' : 'Land bevestigen'}</summary>
        <ActionForm key={year} action={confirmCountryAction} needs="listed_states.confirm" submit="Bevestigen" keepValues className="mt-3 flex max-w-2xl flex-col gap-5">
          <input type="hidden" name="year" value={year} /><input type="hidden" name="key" value={p.key} />
          <div className={PAIR}>
            <Field label="Land (twee letters)" htmlFor={`${p.key}-country`} hint="Waar de begunstigde gevestigd is of de rekening heeft. BE als het land uit de boeken niet klopt."><Input id={`${p.key}-country`} name="country" defaultValue={suggested} maxLength={2} autoComplete="off" /></Field>
            <Field label="Aard van de betalingen" htmlFor={`${p.key}-nature`}><Input id={`${p.key}-nature`} name="nature" defaultValue={p.confirmed?.nature ?? ''} maxLength={500} autoComplete="off" /></Field>
          </div>
          <Field label="Volledig adres" htmlFor={`${p.key}-address`} hint="Leeg neemt het adres van de relatie."><Input id={`${p.key}-address`} name="address" defaultValue={p.confirmed?.address ?? ''} maxLength={500} autoComplete="off" /></Field>
        </ActionForm>
      </details>
    </section>
  );
}

const STATE = {
  due: 'Het formulier 275F is nodig.',
  check: 'Het formulier 275F is nodig als de landen hieronder kloppen. Bevestig ze.',
  below: 'Onder de grens van 100.000 euro: geen formulier 275F nodig voor wat hier staat.',
} as const;

/** Payments to listed States and form 275F (BE81). */
export default async function ListedStatesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  const administration = await getAdministration(ctx);
  if (administration.bookkeepingCountry !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const v = administration.legalForm === 'company' && year >= LISTED_STATES_FIRST_YEAR ? await getListedStates(ctx, { year }) : null;
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Betalingen naar belastingparadijzen, ${year}`} description="Een vennootschap geeft betalingen naar landen op een van de drie lijsten aan op het formulier 275F, bij de aangifte vennootschapsbelasting. Dat moet als alle betalingen en gegroeide schulden samen in een jaar 100.000 euro of meer zijn. Zonder formulier zijn ze niet aftrekbaar. Bedragen in EUR.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {!v ? <p className="text-sm">{administration.legalForm === 'company' ? `De landenlijsten in de app beginnen in ${LISTED_STATES_FIRST_YEAR}.` : 'Dit formulier is er alleen voor een vennootschap.'}</p> : (
        <>
          <Alert className="mb-4" variant={v.state === 'below' ? 'default' : 'destructive'} data-testid="form-state">
            <AlertDescription><p>{STATE[v.state]}</p><p>Bevestigd: <Money cents={v.confirmedCents} />. Nog te bevestigen: <Money cents={v.openCents} />.</p></AlertDescription>
          </Alert>
          <ul className="mb-4 list-disc pl-5 text-sm">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          {v.payees.length === 0 && <p className="border-t border-rule py-5 text-sm">Geen betalingen gevonden naar een land op de lijsten.</p>}
          {v.payees.map((p) => <Payee key={p.key} payee={p} year={year} />)}
          {v.otherCountries.length > 0 && (
            <section className="border-t border-rule py-5"><h2 className="mb-2 text-lg">Andere landen</h2>
              <p className="mb-2 text-sm text-muted-foreground">Deze betalingen tellen nu niet mee.</p>
              <Table><TableBody>{v.otherCountries.map((c) => <TableRow key={c.country}><TableCell>{c.name} ({c.country})</TableCell><TableCell className="whitespace-normal">{c.askGlobalForum && 'Stond eind 2021 op de lijst van het Mondiaal Forum. Kijk na of dat nog zo is.'}</TableCell><TableCell className="text-right"><Money cents={c.paidCents} bare /></TableCell></TableRow>)}</TableBody></Table>
            </section>
          )}
          <section className="border-t border-rule py-5"><h2 className="mb-2 text-lg">Landen</h2>
            <ul className="flex flex-col gap-2 text-sm">
              {v.lists.map((l) => <li key={`${l.list}-${l.from}`}>{LISTS[l.list]}, vanaf {formatDateNl(l.from)}{l.until && ` tot en met ${formatDateNl(l.until)}`}: {l.countries.map((c) => countryName('nl', c)).join(', ')}. <span className="break-all text-muted-foreground">Bron: {l.source}</span></li>)}
              {v.added.map((a) => (
                <li key={a.country} className="flex flex-wrap items-center gap-3">
                  <span>Zelf toegevoegd: {land(a.country)}, van {formatDateNl(a.from)} tot en met {formatDateNl(a.until)}. {a.source}</span>
                  <ActionForm action={removeCountryAction} needs="listed_states.remove_country" submit="Weghalen" variant="outline"><input type="hidden" name="year" value={year} /><input type="hidden" name="country" value={a.country} /></ActionForm>
                </li>
              ))}
            </ul>
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer underline underline-offset-4">Land toevoegen</summary>
              <ActionForm key={year} action={addCountryAction} needs="listed_states.add_country" submit="Toevoegen" variant="outline" className="mt-3 flex max-w-2xl flex-col gap-5">
                <input type="hidden" name="year" value={year} />
                <Field label="Land (twee letters)" htmlFor="state-country"><Input id="state-country" name="country" maxLength={2} autoComplete="off" /></Field>
                <div className={PAIR}>
                  <Field label="Vanaf" htmlFor="state-from" hint="Leeg is 1 januari."><Input id="state-from" name="from" type="date" /></Field>
                  <Field label="Tot en met" htmlFor="state-until" hint="Leeg is 31 december."><Input id="state-until" name="until" type="date" /></Field>
                </div>
                <Field label="Bron" htmlFor="state-source" hint="Bijvoorbeeld: lijst van Staten van de FOD Financiën, met de datum."><Input id="state-source" name="source" maxLength={500} autoComplete="off" /></Field>
              </ActionForm>
            </details>
          </section>
          <p className="border-t border-rule py-5 text-sm text-muted-foreground">De app dient niets in. Neem de gegevens over op het formulier 275F in BizTax, en laat je boekhouder ze nakijken. Betalingen via een tussenpersoon en betalingen in natura of contant herkent de app niet.</p>
        </>
      )}
    </div>
  );
}
