import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { TAX_YEARS } from '@/core/belgium/corporate-tax';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type TaxAdvice, getTaxAdvice } from '@/services/belgium/tax-advice';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { saveAdviceAction } from './actions';

export const metadata: Metadata = { title: 'Fiscaal advies' };

type Advice = TaxAdvice['advices'][number];

function Figures({ v }: { v: TaxAdvice }) {
  const t = v.corporateTax;
  const rows: [string, number][] = [
    ['Belastbare winst', t.taxableCents],
    ['Belasting', t.taxCents],
    ['Vermeerdering door te weinig voorafbetalingen', t.surchargeCents],
    ['Voorafbetalingen', t.advanceCents],
    [t.dueCents < 0 ? 'Terug te krijgen' : 'Te betalen', Math.abs(t.dueCents)],
    ['Bezoldiging bestuurders (rekening 618000)', v.directorPay.bookedCents],
    ['Minimumbezoldiging voor het verlaagde tarief', v.directorPay.minimumCents],
    ['Verworpen autokosten', v.cars.reduce((n, c) => n + c.rejectedCents, 0)],
  ];
  return (
    <section>
      <Table className="max-w-2xl" data-testid="advice-figures"><TableBody>{rows.map(([label, cents]) => <TableRow key={label}><TableCell className="whitespace-normal">{label}</TableCell><TableCell className="text-right"><Money cents={cents} bare /></TableCell></TableRow>)}</TableBody></Table>
      <p className="mt-3 text-sm text-muted-foreground">
        Meer cijfers: <Link className="underline underline-offset-4" href={`/rapporten/jaareinde/vennootschapsbelasting?jaar=${v.year}`}>vennootschapsbelasting</Link>, <Link className="underline underline-offset-4" href={`/rapporten/jaareinde/jaarrekening?jaar=${v.year}`}>jaarrekening</Link> en <Link className="underline underline-offset-4" href={`/rapporten/jaareinde/wagens?jaar=${v.year}`}>wagenregister</Link>.
        {v.yearCheck.length > 0 && ` De jaarcontrole heeft nog ${v.yearCheck.length} ${v.yearCheck.length === 1 ? 'open punt' : 'open punten'}.`}
      </p>
    </section>
  );
}

/** The text is shown as plain text: React escapes it, so nothing in it can run. */
function AdviceText({ a }: { a: Advice }) {
  return (
    <div className="text-sm" data-testid="advice">
      <p className="text-muted-foreground">Van {formatDateNl(a.createdAt.slice(0, 10))}{a.by && `, bewaard door ${a.by}`}{a.provisional && ', op voorlopige cijfers'}.</p>
      {a.figuresChanged && <Alert className="my-3" data-testid="advice-outdated"><AlertDescription>De cijfers zijn veranderd sinds dit advies. Toen was de belastbare winst {formatEuro(a.figures.taxableCents)} en de belasting {formatEuro(a.figures.taxCents)}.</AlertDescription></Alert>}
      <p className="my-3 whitespace-pre-line">{a.summary}</p>
      {a.assumptions && <p className="my-3 whitespace-pre-line">Aannames: {a.assumptions}</p>}
      {a.recommendations.map((r, n) => (
        <section key={n} className="border-t py-4">
          <h3 className="font-medium">{r.title}</h3>
          <p className="my-2 whitespace-pre-line">{r.text}</p>
          <p className="text-muted-foreground">Bedrag: <Money cents={r.amountCents} />. Uiterste datum: {formatDateNl(r.deadline)}. Wettelijke basis: {r.legalBasis}</p>
        </section>
      ))}
    </div>
  );
}

function AdviceForm({ v }: { v: TaxAdvice }) {
  const last = v.advices[0];
  const rows = [...(last?.recommendations ?? []), null, null].slice(0, 20);
  return (
    <ActionForm action={saveAdviceAction} needs="tax_advice.save" submit="Nieuwe versie bewaren" testId="advice-form" className="mt-4 flex max-w-2xl flex-col gap-5 text-sm">
      <input type="hidden" name="year" value={v.year} />
      <Field label="Samenvatting" htmlFor="summary"><Textarea id="summary" name="summary" maxLength={5000} defaultValue={last?.summary} /></Field>
      <Field label="Aannames" htmlFor="assumptions" hint="Wat de app niet weet, zoals de personenbelasting van de bestuurder of je plannen."><Textarea id="assumptions" name="assumptions" maxLength={5000} defaultValue={last?.assumptions} /></Field>
      {rows.map((r, n) => (
        <fieldset key={n} className="flex flex-col gap-4 border-t border-rule pt-4">
          <legend className="sr-only">Aanbeveling {n + 1}</legend>
          <input type="hidden" name="row" value={n} />
          <Field label={`Aanbeveling ${n + 1}`} htmlFor={`title.${n}`} hint={r ? undefined : 'Laat leeg als je er geen meer hebt.'}><Input id={`title.${n}`} name={`title.${n}`} maxLength={200} defaultValue={r?.title} /></Field>
          <Field label="Uitleg" htmlFor={`text.${n}`}><Textarea id={`text.${n}`} name={`text.${n}`} maxLength={5000} defaultValue={r?.text} /></Field>
          <Field label="Wettelijke basis" htmlFor={`legalBasis.${n}`}><Input id={`legalBasis.${n}`} name={`legalBasis.${n}`} maxLength={500} defaultValue={r?.legalBasis} /></Field>
          <div className="grid gap-4 @2xl/main:grid-cols-2">
            <Field label="Bedrag" htmlFor={`amount.${n}`}><Input id={`amount.${n}`} name={`amount.${n}`} inputMode="decimal" className="text-right" defaultValue={r ? formatEuro(r.amountCents).slice(4) : ''} /></Field>
            <Field label="Uiterste datum" htmlFor={`deadline.${n}`}><Input id={`deadline.${n}`} name={`deadline.${n}`} type="date" defaultValue={r?.deadline} /></Field>
          </div>
        </fieldset>
      ))}
    </ActionForm>
  );
}

/** Advice for a year next to the figures it is about (BE44). */
export default async function AdviesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  const administration = await getAdministration(ctx);
  if (administration.bookkeepingCountry !== 'BE') notFound();
  if (administration.legalForm !== 'company') return <ReportHeader title="Fiscaal advies" description="Deze pagina gaat over de vennootschapsbelasting en is er alleen voor een vennootschap." />;
  const year = parseYear(await searchParams);
  const v = TAX_YEARS.some((y) => y === year) ? await getTaxAdvice(ctx, { year }) : null;
  const [latest, ...older] = v?.advices ?? [];
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Fiscaal advies, ${year}`} description="De cijfers komen uit de app. Het advies schrijf je zelf, of laat je schrijven door een AI-assistent die met de app verbonden is. Bedragen in EUR."><FilterForm><YearSelect year={year} /></FilterForm></ReportHeader>
      {!v ? (
        <p className="text-sm">De tarieven zijn alleen bekend voor de boekjaren {TAX_YEARS.join(' en ')}. Kies een van die jaren.</p>
      ) : (
        <>
          <Alert className="mb-4" data-testid="advice-confirm"><AlertDescription>Laat elk advies bevestigen door je boekhouder of belastingadviseur voor je iets beslist. De app controleert de tekst en de wettelijke basis niet.</AlertDescription></Alert>
          {v.provisional.length > 0 && <Alert className="mb-4" data-testid="advice-provisional"><AlertDescription><p>Deze cijfers zijn voorlopig:</p><ul className="list-disc pl-5">{v.provisional.map((p) => <li key={p}>{p}</li>)}</ul></AlertDescription></Alert>}
          <Figures v={v} />
          <h2 className="mt-8 mb-2 text-lg">Advies</h2>
          {latest ? <AdviceText a={latest} /> : <p className="text-sm">Er is nog geen advies voor {year}.</p>}
          <details className="mt-6 border-t border-rule pt-4"><summary className="cursor-pointer text-lg">{latest ? 'Advies aanpassen' : 'Zelf een advies schrijven'}</summary><AdviceForm key={`${year}.${latest?.id ?? ''}`} v={v} /></details>
          {older.length > 0 && <details className="mt-6 border-t border-rule pt-4"><summary className="cursor-pointer text-lg">Vorige versies ({older.length})</summary>{older.map((a) => <div key={a.id} className="mt-4 border-t border-rule pt-4"><AdviceText a={a} /></div>)}</details>}
        </>
      )}
    </div>
  );
}
