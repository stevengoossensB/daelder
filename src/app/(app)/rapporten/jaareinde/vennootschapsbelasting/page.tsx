import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ADJUSTMENT_CODES, ADJUSTMENT_CODE_LIST, INVESTMENT_CATEGORIES, INVESTMENT_LABELS, TAX_SECTIONS, TAX_SECTION_LABELS, TAX_YEARS } from '@/core/belgium/corporate-tax';
import { formatEuro } from '@/core/money';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type TaxView, getCorporateTax } from '@/services/belgium/corporate-tax';
import { FilterForm, Money, ReportHeader, YearSelect, parseYear } from '../../shared';
import { saveCorporateTaxAction } from './actions';

export const metadata: Metadata = { title: 'Vennootschapsbelasting' };

const GROUP = 'flex flex-col gap-5 border-t border-rule pt-4';
const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';
const euro = (cents: number | null) => (cents === null ? '' : formatEuro(cents).slice(4));

function Amount({ name, label, cents, hint }: { name: string; label: string; cents: number | null; hint?: string }) {
  return <Field label={label} htmlFor={name} hint={hint}><Input id={name} name={name} inputMode="decimal" defaultValue={euro(cents)} className="max-w-56 text-right" /></Field>;
}

function Choice({ name, label, value, hint }: { name: string; label: string; value: boolean | null; hint?: string }) {
  return (
    <Field label={label} htmlFor={name} hint={hint}>
      <NativeSelect id={name} name={name} defaultValue={value === null ? '' : value ? 'yes' : 'no'}><option value="">Nog niet gekozen</option><option value="yes">Ja</option><option value="no">Nee</option></NativeSelect>
    </Field>
  );
}

function Outcome({ v }: { v: TaxView }) {
  const rows: [string, number, boolean?][] = [['Belastbare winst', v.taxableCents], ['Belasting', v.taxCents], ['Vermeerdering door te weinig voorafbetalingen', v.surchargeCents], ['Voorafbetalingen', 0 - v.advanceCents], ['Roerende voorheffing', 0 - v.withholdingCents], [v.dueCents < 0 ? 'Terug te krijgen' : 'Te betalen', Math.abs(v.dueCents), true]];
  const difference = v.taxCents + v.surchargeCents - v.bookedTaxCents;
  return (
    <section>
      <Table className="max-w-2xl" data-testid="tax-outcome">
        <TableBody>{rows.map(([label, cents, strong]) => <TableRow key={label} className={strong ? 'font-medium' : undefined}><TableCell className="whitespace-normal">{label}</TableCell><TableCell className="text-right"><Money cents={cents} bare /></TableCell></TableRow>)}</TableBody>
      </Table>
      <p className="mt-3 text-sm text-muted-foreground">
        Op rekening 67 staat <Money cents={v.bookedTaxCents} />. {difference === 0 ? 'Dat klopt met de berekening.' : <>Dat is <Money cents={Math.abs(difference)} /> {difference > 0 ? 'minder' : 'meer'} dan de berekening. Pas de geraamde belasting aan met een memoriaalboeking op 670000 en 450000 voor je het jaar afsluit. De belastbare winst verandert daar niet door.</>}
      </p>
    </section>
  );
}

function Codes({ v }: { v: TaxView }) {
  return (
    <>
      {TAX_SECTIONS.map((section) => (
        <section key={section} className="mt-8">
          <h2 className="mb-2 text-lg">{TAX_SECTION_LABELS[section]}</h2>
          <Table>
            <TableHeader><TableRow><TableHead>Code</TableHead><TableHead>Omschrijving</TableHead>{section === 'reserves' && <TableHead className="text-right">Begin</TableHead>}<TableHead className="text-right">{section === 'reserves' ? 'Einde' : 'Bedrag'}</TableHead></TableRow></TableHeader>
            <TableBody>
              {v.lines.filter((l) => l.section === section).map((l) => (
                <TableRow key={l.code} data-testid={`code-${section}-${l.code}`}>
                  <TableCell>{l.code}</TableCell>
                  <TableCell className="whitespace-normal">{l.label}</TableCell>
                  {section === 'reserves' && <TableCell className="text-right">{l.startCents !== undefined && <Money cents={l.startCents} bare />}</TableCell>}
                  <TableCell className="text-right"><Money cents={l.cents} bare /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
      <section className="mt-8">
        <h2 className="mb-2 text-lg">Ja of nee</h2>
        <Table><TableBody>{v.answers.map((a) => <TableRow key={a.code}><TableCell>{a.code}</TableCell><TableCell className="whitespace-normal">{a.label}</TableCell><TableCell>{a.yes === null ? 'Nog te kiezen' : a.yes ? 'Ja' : 'Nee'}</TableCell></TableRow>)}</TableBody></Table>
      </section>
    </>
  );
}

function Details({ v }: { v: TaxView }) {
  const i = v.input;
  const rows = i.adjustments.length + 3;
  return (
    <ActionForm action={saveCorporateTaxAction} needs="corporate_tax.save" submit="Bewaren" testId="tax-form" keepValues className="mt-4 flex max-w-3xl flex-col gap-8 text-sm">
      <input type="hidden" name="year" value={v.year} />
      <fieldset className={GROUP}>
        <legend className="font-medium">Tarief</legend>
        <div className={PAIR}>
          <Choice name="smallCompany" label="Kleine vennootschap" value={i.smallCompany} hint="Hoogstens één grens overschreden: 50 werknemers, omzet of balanstotaal. Verbonden vennootschappen tellen mee." />
          <Field label="Waarom" htmlFor="smallReason"><Input id="smallReason" name="smallReason" maxLength={1000} defaultValue={i.smallReason} /></Field>
          <Choice name="reducedRate" label="Verlaagd tarief van 20%" value={i.reducedRate} hint={`Onder meer: aandelen voor minstens de helft bij natuurlijke personen, en een bestuurder met minstens ${formatEuro(v.minDirectorPayCents)} bezoldiging of evenveel als de belastbare winst (niet in de eerste vier boekjaren).`} />
          <Field label="Waarom" htmlFor="reducedReason"><Input id="reducedReason" name="reducedReason" maxLength={1000} defaultValue={i.reducedReason} /></Field>
          <Choice name="surchargeExempt" label="Een van de eerste drie boekjaren" value={i.surchargeExempt} hint="Een kleine vennootschap betaalt dan geen vermeerdering." />
        </div>
        <label className="flex items-start gap-3"><input type="checkbox" name="lossLimitExempt" defaultChecked={i.lossLimitExempt} className="mt-1" /><span>Een van de eerste vier belastbare tijdperken van een kleine vennootschap (geen grens op oude verliezen)</span></label>
      </fieldset>
      <fieldset className={GROUP}>
        <legend className="font-medium">Voorafbetalingen</legend>
        <div className={PAIR}>{[0, 1, 2, 3].map((q) => <Amount key={q} name={`advance${q + 1}`} label={`Kwartaal ${q + 1}`} cents={i.advanceCents?.[q] ?? null} />)}</div>
        <Amount name="withholding" label="Verrekenbare roerende voorheffing" cents={i.withholdingCents || null} />
      </fieldset>
      <fieldset className={GROUP}>
        <legend className="font-medium">Van vorige jaren</legend>
        <div className={PAIR}>
          <Amount name="openingLoss" label="Fiscale verliezen" cents={i.openingLossCents} hint={v.carried.lossCents === null ? 'Code 1730 van de vorige aangifte. Vul 0 in als er geen zijn.' : `Leeg laten neemt ${formatEuro(v.carried.lossCents)} over van ${v.year - 1}.`} />
          <Amount name="openingInvestment" label="Investeringsaftrek" cents={i.openingInvestmentCents} hint={v.carried.investmentCents === null ? 'Uit het vorige formulier 275U. Vul 0 in als er geen is.' : `Leeg laten neemt ${formatEuro(v.carried.investmentCents)} over van ${v.year - 1}.`} />
          <Amount name="openingInvestmentLapsing" label="Deel dat na dit jaar vervalt" cents={i.openingInvestmentLapsingCents || null} hint="Gewone aftrek op investeringen van voor 2025: die kan maar één jaar mee." />
        </div>
      </fieldset>
      <fieldset className={GROUP}>
        <legend className="font-medium">Kosten</legend>
        <Amount name="restaurant" label="Waarvan restaurant" cents={i.restaurantCents} hint={`Op de rekening voor restaurant en onthaal staat ${formatEuro(v.receptionCents)}. De rest is onthaal.`} />
        <p>Andere verworpen uitgaven en vrijgestelde giften</p>
        <input type="hidden" name="adjustmentRows" value={rows} />
        {Array.from({ length: rows }, (_, n) => (
          <div key={n} className="grid gap-3 @2xl/main:grid-cols-[2fr_1fr_2fr]">
            <NativeSelect name={`adjustment${n}.code`} aria-label={`Correctie ${n + 1}: code`} defaultValue={i.adjustments[n]?.code ?? '1203'}>{ADJUSTMENT_CODE_LIST.map((c) => <option key={c} value={c}>{c} {ADJUSTMENT_CODES[c]}</option>)}</NativeSelect>
            <Input name={`adjustment${n}.amount`} aria-label={`Correctie ${n + 1}: bedrag`} inputMode="decimal" placeholder="Bedrag" defaultValue={euro(i.adjustments[n]?.cents ?? null)} className="text-right" />
            <Input name={`adjustment${n}.reason`} aria-label={`Correctie ${n + 1}: reden`} placeholder="Reden" maxLength={1000} defaultValue={i.adjustments[n]?.reason ?? ''} />
          </div>
        ))}
      </fieldset>
      {v.investments.length > 0 && (
        <fieldset className={GROUP}>
          <legend className="font-medium">Investeringen van {v.year}</legend>
          <p className="text-muted-foreground">Geen aftrek voor tweedehands materiaal, personenauto’s, gebouwen voor verhuur en wat anderen gebruiken. Voor thematische aftrek is een attest van het gewest nodig, gevraagd binnen drie maanden na het boekjaar.</p>
          {v.investments.map((a) => (
            <div key={a.assetId} className="grid items-center gap-3 @2xl/main:grid-cols-[2fr_1fr_2fr]">
              <input type="hidden" name="asset" value={a.assetId} />
              <span>{a.name}, <Money cents={a.costCents} /></span>
              <NativeSelect name={`category.${a.assetId}`} aria-label={`${a.name}: aftrek`} defaultValue={a.category ?? ''}><option value="">Nog niet gekozen</option>{INVESTMENT_CATEGORIES.map((c) => <option key={c} value={c}>{INVESTMENT_LABELS[c]}</option>)}</NativeSelect>
              <Input name={`reason.${a.assetId}`} aria-label={`${a.name}: reden`} placeholder="Reden" maxLength={1000} defaultValue={a.reason} />
            </div>
          ))}
        </fieldset>
      )}
    </ActionForm>
  );
}

/** The corporate tax of a Belgian company per code of the return (BE36). */
export default async function VennootschapsbelastingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  const administration = await getAdministration(ctx);
  if (administration.bookkeepingCountry !== 'BE') notFound();
  if (administration.legalForm !== 'company') return <ReportHeader title="Vennootschapsbelasting" description="Alleen een vennootschap betaalt vennootschapsbelasting. De winst van een eenmanszaak staat in de personenbelasting." />;
  const year = parseYear(await searchParams);
  const known = TAX_YEARS.some((y) => y === year);
  const v = known ? await getCorporateTax(ctx, { year }) : null;
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Vennootschapsbelasting, ${year}`} description={`Van het resultaat naar de belasting, met de codes van de aangifte (aanslagjaar ${year + 1}). Je typt ze zelf over in BizTax; de app dient niets in. Laat de eerste berekening nakijken door je boekhouder. Bedragen in EUR.`}>
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {!v ? (
        <p className="text-sm">De tarieven zijn alleen bekend voor de boekjaren {TAX_YEARS.join(' en ')}. Kies een van die jaren.</p>
      ) : (
        <>
          {v.provisional.length > 0 && <Alert className="mb-4" data-testid="tax-provisional"><AlertDescription><p>Deze cijfers zijn voorlopig:</p><ul className="list-disc pl-5">{v.provisional.map((p) => <li key={p}>{p}</li>)}</ul></AlertDescription></Alert>}
          {v.warnings.length > 0 && <Alert className="mb-4" data-testid="tax-warnings"><AlertDescription><ul className="list-disc pl-5">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>}
          <Outcome v={v} />
          <details className="my-6 border-t border-rule pt-4" open={!v.saved}><summary className="cursor-pointer text-lg">Wat de boekhouding niet weet</summary><Details key={year} v={v} /></details>
          <Codes v={v} />
          <p className="mt-8 text-sm text-muted-foreground">Bronnen van de tarieven: {v.sources.map((s, n) => <span key={s.url}>{n > 0 && ', '}<a className="underline underline-offset-4" href={s.url} target="_blank" rel="noreferrer">{s.label}</a></span>)}.</p>
        </>
      )}
    </div>
  );
}
