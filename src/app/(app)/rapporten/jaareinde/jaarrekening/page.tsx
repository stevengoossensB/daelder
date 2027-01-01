import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { DownloadExport } from '@/components/download-export';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { type AnnualAccountsInput, COMPANY_FORMS, COMPANY_FORM_CODES, COURTS, MODEL_LABELS, MODEL_SIZES } from '@/core/belgium/annual-accounts';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type AnnualAccountsView, getAnnualAccounts } from '@/services/belgium/annual-accounts';
import { FilterForm, Money, ReportHeader, YearSelect, currentYear, parseYear } from '../../shared';
import { saveAnnualAccountsAction } from './actions';
import { FullNotesFields } from './full-notes';

export const metadata: Metadata = { title: 'Jaarrekening' };

const SECTIONS = { assets: 'Activa', liabilities: 'Passiva', income: 'Resultatenrekening', appropriation: 'Resultaatverwerking' } as const;
const PRIOR = { filing: 'De cijfers van vorig jaar komen uit de neergelegde jaarrekening.', books: 'De cijfers van vorig jaar komen uit deze boekhouding.' } as const;
const GROUP = 'flex flex-col gap-5 border-t border-rule pt-4';
const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';
const euro = (cents: number | null) => (cents === null ? '' : formatEuro(cents).slice(4));

function Check({ name, checked, children }: { name: string; checked: boolean; children: React.ReactNode }) {
  return <label className="flex items-start gap-3"><input type="checkbox" name={name} defaultChecked={checked} className="mt-1" /><span>{children}</span></label>;
}

function Figures({ v }: { v: AnnualAccountsView }) {
  return (Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((section) => {
    const rows = v.rubrics.filter((r) => r.section === section);
    return rows.length === 0 ? null : (
      <section key={section} className="mt-8">
        <h2 className="mb-2 text-lg">{SECTIONS[section]}</h2>
        <Table>
          <TableHeader><TableRow><TableHead>Rubriek</TableHead><TableHead>Code</TableHead><TableHead className="text-right">{v.year}</TableHead><TableHead className="text-right">{v.year - 1}</TableHead></TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.code} data-testid="rubric">
                <TableCell className="whitespace-normal">{r.label}</TableCell>
                <TableCell>{r.code}</TableCell>
                <TableCell className="text-right"><Money cents={r.currentCents} bare /></TableCell>
                <TableCell className="text-right">{v.prior && <Money cents={r.priorCents} bare />}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    );
  });
}

function DirectorFields({ d, i }: { d?: AnnualAccountsInput['directors'][number]; i: number }) {
  const field = (name: keyof AnnualAccountsInput['directors'][number], label: string, fallback = '', type = 'text') => (
    <Field label={label} htmlFor={`director${i}-${name}`}><Input id={`director${i}-${name}`} name={`director${i}.${name}`} type={type} defaultValue={d?.[name] ?? fallback} maxLength={200} /></Field>
  );
  return (
    <fieldset className="flex flex-col gap-4 rounded-lg border border-rule p-4">
      <legend className="px-1">{d ? `${d.firstName} ${d.lastName}` : 'Bestuurder toevoegen'}</legend>
      <div className={PAIR}>{field('firstName', 'Voornaam')}{field('lastName', 'Naam')}{field('function', 'Functie', 'Bestuurder')}{field('street', 'Straat')}{field('number', 'Huisnummer')}{field('postalCode', 'Postcode')}{field('city', 'Gemeente')}{field('country', 'Land (code)', 'BE')}{field('mandateFrom', 'Begin van het mandaat (optioneel)', '', 'date')}{field('mandateTo', 'Einde van het mandaat (optioneel)', '', 'date')}</div>
    </fieldset>
  );
}

function Details({ v }: { v: AnnualAccountsView }) {
  const { input } = v;
  const rows = Math.min(input.directors.length + 1, 50);
  const plain = (name: 'street' | 'number' | 'postalCode' | 'city', label: string) => <Field label={label} htmlFor={`aa-${name}`}><Input id={`aa-${name}`} name={name} defaultValue={input.address[name]} /></Field>;
  const money = (name: string, label: string, cents: number | null, hint?: string) => <Field label={label} htmlFor={`aa-${name}`} hint={hint}><Input id={`aa-${name}`} name={name} inputMode="decimal" defaultValue={euro(cents)} className="text-right" /></Field>;
  return (
    // The key brings in a new empty row once a director or a line is saved, and the notes once the full model is chosen.
    <ActionForm key={`${v.year}-${rows}-${input.modelSize}-${input.legalForm}-${input.full.participations.length}-${Object.values(input.full.lines).flat().length}`} action={saveAnnualAccountsAction} needs="annual_accounts.save" submit="Bewaren" testId="annual-accounts-form" keepValues className="mt-10 flex max-w-3xl flex-col gap-6 text-sm">
      <h2 className="text-lg">Wat de boekhouding niet weet</h2>
      <input type="hidden" name="year" value={v.year} />
      <input type="hidden" name="directorRows" value={rows} />
      <div className={GROUP}>
        <div className={PAIR}>
          <Field label="Model" htmlFor="aa-model" hint="Micro: hoogstens één van 10 werknemers, 900.000 euro omzet en 450.000 euro balanstotaal overschreden, en geen moeder- of dochtervennootschap. Volledig: verplicht boven de grenzen van het verkort model, voor wie genoteerd is, en vrij te kiezen voor de anderen.">
            <NativeSelect id="aa-model" name="modelSize" defaultValue={input.modelSize}>{MODEL_SIZES.map((m) => <option key={m} value={m}>{MODEL_LABELS[m]}</option>)}</NativeSelect>
          </Field>
          <Field label="Rechtsvorm" htmlFor="aa-form">
            <NativeSelect id="aa-form" name="legalForm" defaultValue={input.legalForm}>{COMPANY_FORM_CODES.map((c) => <option key={c} value={c}>{COMPANY_FORMS[c].label}</option>)}</NativeSelect>
          </Field>
          {plain('street', 'Straat van de zetel')}{plain('number', 'Nummer')}{plain('postalCode', 'Postcode')}{plain('city', 'Gemeente')}
          <Field label="Ondernemingsrechtbank" htmlFor="aa-court">
            <NativeSelect id="aa-court" name="court" defaultValue={input.court}><option value="">Kies een rechtbank</option>{COURTS.map((c) => <option key={c} value={c}>{c}</option>)}</NativeSelect>
          </Field>
          <Field label="Recentste stuk neergelegd op" htmlFor="aa-deed" hint="De datum van de oprichting of de laatste statutenwijziging in het vennootschapsdossier."><Input id="aa-deed" name="lastDeedOn" type="date" defaultValue={input.lastDeedOn ?? ''} /></Field>
          <Field label="Algemene vergadering" htmlFor="aa-approved" hint="De vergadering die deze jaarrekening goedkeurt."><Input id="aa-approved" name="approvedOn" type="date" defaultValue={input.approvedOn ?? ''} /></Field>
        </div>
        <Check name="firstYear" checked={input.firstYear}>Dit is het eerste boekjaar van de vennootschap</Check>
        <Check name="priorIdentical" checked={input.priorIdentical}>De cijfers van vorig jaar zijn dezelfde als in de vorige neerlegging</Check>
        {input.modelSize === 'full' ? input.discloseTurnover && <input type="hidden" name="discloseTurnover" value="on" /> : <Check name="discloseTurnover" checked={input.discloseTurnover}>Toon de omzet en de aankopen, niet alleen de brutomarge</Check>}
        <Check name="accountantVerified" checked={input.accountantVerified}>Een externe accountant of revisor heeft de jaarrekening nagekeken of verbeterd</Check>
      </div>
      <div className={GROUP}>
        <h3 className="font-medium">Cijfers voor de toelichting</h3>
        <div className={PAIR}>
          {money('debtOverFiveYears', 'Schulden die na meer dan vijf jaar vervallen', input.debtOverFiveYearsCents ?? v.loansOverFiveYearsCents, `Een deel van de schulden op meer dan één jaar. Vul 0 in als er geen zijn.${v.loansOverFiveYearsCents === null ? '' : ` Volgens het leningenregister: ${euro(v.loansOverFiveYearsCents)}.`}`)}
          <Field label="Gemiddeld aantal werknemers" htmlFor="aa-employees" hint="In voltijdse equivalenten. Verplicht bij het verkort model. Bij het volledig model kun je in toelichting 6.10 een cijfer na de komma geven."><Input id="aa-employees" name="employees" inputMode="numeric" defaultValue={input.employees ?? ''} className="text-right" /></Field>
        </div>
        <p className="text-muted-foreground">Uitgekeerde winst gaat naar de aandeelhouders, tenzij je hier iets anders invult.</p>
        <div className="grid gap-5 @2xl/main:grid-cols-3">{money('toDirectors', 'Aan bestuurders', input.toDirectorsCents)}{money('toEmployees', 'Aan werknemers', input.toEmployeesCents)}{money('toOthers', 'Aan anderen', input.toOthersCents)}</div>
      </div>
      <div className={GROUP}>
        <h3 className="font-medium">Bestuurders</h3>
        <p className="text-muted-foreground">Deze adressen worden openbaar met de jaarrekening. Een bestuurder mag het adres van de vennootschap gebruiken. Een rij zonder naam telt niet mee.</p>
        {Array.from({ length: rows }, (_, i) => <DirectorFields key={i} i={i} d={input.directors[i]} />)}
      </div>
      {v.full && <FullNotesFields v={v} full={v.full} />}
      <div className={GROUP}>
        <Field label="Waarderingsregels" htmlFor="aa-rules" hint="Hoe je afschrijft en hoe je vorderingen, voorraden en schulden waardeert. Volgend jaar staat deze tekst er al."><Textarea id="aa-rules" name="valuationRules" rows={8} defaultValue={input.valuationRules} /></Field>
        <Field label="Andere inlichtingen (optioneel)" htmlFor="aa-other"><Textarea id="aa-other" name="otherInformation" rows={4} defaultValue={input.otherInformation} /></Field>
      </div>
    </ActionForm>
  );
}

/** The annual accounts for the National Bank: Belgian companies only (BE34). */
export default async function JaarrekeningPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  const administration = await getAdministration(ctx);
  if (administration.bookkeepingCountry !== 'BE') notFound();
  if (administration.legalForm !== 'company') return <ReportHeader title="Jaarrekening" description="Alleen een vennootschap legt een jaarrekening neer bij de Nationale Bank." />;
  const year = Math.max(parseYear(await searchParams, currentYear() - 1), 2022);
  const v = await getAnnualAccounts(ctx, { year, form: true });
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Jaarrekening ${year}`} description="Voor de Balanscentrale van de Nationale Bank. Neerleggen doe je zelf, binnen 30 dagen na de goedkeuring en ten laatste zeven maanden na het einde van het boekjaar.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {v.missing.length > 0 ? (
        <Alert data-testid="annual-accounts-missing"><AlertDescription><p>Dit ontbreekt nog voor het bestand:</p><ul className="mt-2 list-disc pl-5">{v.missing.map((m) => <li key={m}>{m}</li>)}</ul></AlertDescription></Alert>
      ) : (
        <p data-testid="annual-accounts-ready">Alles is ingevuld. Laad het pakket op in de toepassing van de Nationale Bank; die controleert het voor je betaalt.</p>
      )}
      {(v.warnings.length > 0 || v.sizeLimitsExceeded > 1) && (
        <ul className="mt-4 list-disc pl-5 text-sm" data-testid="annual-accounts-warnings">
          {v.sizeLimitsExceeded > 1 && <li>Dit jaar zijn {v.sizeLimitsExceeded} grenzen van dit model overschreden. Gebeurt dat twee jaar na elkaar, dan heb je een groter model nodig.</li>}
          {v.warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      <div className="mt-6 flex flex-wrap gap-4">
        <DownloadExport kind="annual_accounts_zip" year={year} label="Pakket voor de Nationale Bank (zip)" disabled={v.missing.length > 0} variant="default" />
        <DownloadExport kind="annual_accounts_xbrl" year={year} label="Alleen de jaarrekening (xbrl)" disabled={v.missing.length > 0} />
        <DownloadExport kind="annual_accounts_pdf" year={year} label="Leesbare versie (pdf)" />
      </div>
      <p className="mt-4 text-sm text-muted-foreground">
        In het pakket zitten de jaarrekening, het gebruikte programma en, als je die invult, je <Link href="/instellingen/aangiften" className="text-foreground underline underline-offset-4">contactpersoon voor aangiften</Link>.
      </p>
      <Details v={v} />
      {v.prior && <p className="mt-10 text-sm text-muted-foreground">{PRIOR[v.prior]}</p>}
      <Figures v={v} />
      {v.notes.map((n) => (
        <section key={n.title} className="mt-8">
          <h2 className="mb-2 text-lg">Toelichting: {n.title.toLowerCase()}</h2>
          <Table><TableBody>{n.rubrics.map((r) => <TableRow key={r.code}><TableCell className="whitespace-normal">{r.label}</TableCell><TableCell>{r.code}</TableCell><TableCell className="text-right"><Money cents={r.cents} /></TableCell></TableRow>)}</TableBody></Table>
        </section>
      ))}
    </div>
  );
}
