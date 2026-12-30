import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { COMPANY_FORMS, COMPANY_FORM_CODES } from '@/core/belgium/annual-accounts';
import { DIVIDEND_KIND_LABELS } from '@/core/belgium/dividend';
import { centsAsDecimal, formatEuro } from '@/core/money';
import { optionalCents } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { type DividendItem, type DividendView, dividendInput, getDividend } from '@/services/belgium/dividend';
import { ServiceError } from '@/services/context';
import { getBookkeepingCountry } from '@/services/country';
import { getLegalFormProfile } from '@/services/legal-form';
import { Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { Button } from '@/components/ui/button';
import { createDividendAction, grantDividendAction, saveDividendDocumentsAction } from './actions';

export const metadata: Metadata = { title: 'Dividend' };

const amount = (cents: number) => centsAsDecimal(cents).replace('.', ',');
const percent = (bps: number) => `${amount(bps).replace(/,?0+$/, '')}%`;
const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';

/** What is chosen in the address, or a message about what cannot be read. */
function chosen(params: Record<string, string | string[] | undefined>) {
  const form = new FormData();
  for (const k of ['datum', 'vorm', 'grens']) if (typeof params[k] === 'string') form.set(k, params[k]);
  try {
    const q = { date: String(form.get('datum') ?? '') || undefined, legalForm: COMPANY_FORM_CODES.find((f) => f === form.get('vorm')), unavailableCents: optionalCents(form, 'grens', 'Niet uitkeerbaar') ?? null };
    if (!dividendInput.omit({ year: true }).safeParse(q).success) return { q: {}, error: 'Vul een geldige datum in, en een bedrag dat niet negatief is.' };
    return { q, error: null };
  } catch (e) {
    if (e instanceof ServiceError) return { q: {}, error: e.message };
    throw e;
  }
}

function Item({ i, year }: { i: DividendItem; year: number }) {
  const part = (kind: keyof typeof DIVIDEND_KIND_LABELS, n = '') => <Field key={kind + n} label={DIVIDEND_KIND_LABELS[kind]} htmlFor={`${i.id}-${kind}${n}`}><Input id={`${i.id}-${kind}${n}`} name={`part-${kind}${n}`} inputMode="decimal" className="text-right" /></Field>;
  const bv = i.legalForm === 'bv' || i.legalForm === 'cv';
  return (
    <section className="flex flex-col gap-4 border-t border-rule py-5 text-sm" data-testid="dividend-item">
      <h2 className="text-lg">{i.dividendCents > 0 ? <>Dividend van <Money cents={i.dividendCents} />, {formatDateNl(i.date)}</> : <>Resultaatverwerking, {formatDateNl(i.date)}</>}</h2>
      <p>
        De verdeling staat{' '}
        <Link className="underline underline-offset-4" href={`/memoriaal/${i.manualEntryId}`}>{i.status === 'draft' ? 'als concept klaar bij Memoriaal' : 'definitief in de boeken'}</Link>
        {i.reserves.map((r) => <span key={r.ledgerAccountId}>, <Money cents={Math.abs(r.amountCents)} /> {r.amountCents > 0 ? 'naar' : 'vanuit'} {r.label}</span>)}.
      </p>
      {i.grant && (
        <div className="flex flex-col gap-2" data-testid="dividend-273a">
          <h3 className="font-medium">Gegevens voor de aangifte 273A, toegekend op {formatDateNl(i.grant.grantedOn)}</h3>
          <Table>
            <TableBody>
              {i.grant.parts.map((p, n) => (
                <TableRow key={n}>
                  <TableCell className="whitespace-normal">{DIVIDEND_KIND_LABELS[p.kind]}{p.reserveYear ? ` van ${p.reserveYear}` : ''}</TableCell>
                  <TableCell className="text-right"><Money cents={p.cents} bare /></TableCell>
                  <TableCell className="text-right">{percent(p.rateBps)}</TableCell>
                  <TableCell className="text-right"><Money cents={p.withheldCents} bare /></TableCell>
                </TableRow>
              ))}
              <TableRow><TableCell>In te houden en te storten</TableCell><TableCell /><TableCell /><TableCell className="text-right font-medium"><Money cents={i.grant.withheldCents} bare /></TableCell></TableRow>
              <TableRow><TableCell>Netto voor de aandeelhouders</TableCell><TableCell /><TableCell /><TableCell className="text-right font-medium"><Money cents={i.grant.netCents} bare /></TableCell></TableRow>
            </TableBody>
          </Table>
          <p>
            Dien de aangifte zelf in via MyMinfin en betaal uiterlijk op {formatDateNl(i.grant.returnBefore)}.{' '}
            {i.grant.manualEntryId && <>De roerende voorheffing staat <Link className="underline underline-offset-4" href={`/memoriaal/${i.grant.manualEntryId}`}>{i.grant.status === 'draft' ? 'als concept klaar bij Memoriaal' : 'definitief in de boeken'}</Link>. </>}
            De betalingen boek je bij Bank: het netto dividend op 471000, de roerende voorheffing op 453100.
          </p>
          {i.grant.statement && <p className="text-muted-foreground">Liquiditeitstest vastgesteld door {i.grant.statement.name} op {formatDateNl(i.grant.statement.on)}: {i.grant.statement.text}</p>}
        </div>
      )}
      {!i.grant && i.dividendCents > 0 && i.status === 'posted' && (
        <details>
          <summary className="cursor-pointer underline underline-offset-4">Dividend toekennen en roerende voorheffing berekenen</summary>
          <ActionForm action={grantDividendAction} needs="dividend.create_grant_draft" submit="Boeking klaarzetten" testId="grant-form" keepValues className="mt-4 flex max-w-2xl flex-col gap-5">
            <input type="hidden" name="year" value={year} /><input type="hidden" name="id" value={i.id} />
            <Field label="Toegekend of betaalbaar gesteld op" htmlFor={`${i.id}-on`} hint="De dag waarop de aandeelhouders over het dividend kunnen beschikken. Die dag bepaalt het tarief en de termijn van 15 dagen."><Input id={`${i.id}-on`} name="grantedOn" type="date" /></Field>
            <p>Verdeel het dividend van <Money cents={i.dividendCents} /> over de soorten. Of een aandeel recht geeft op een lager tarief of een vrijstelling, ga je na met je accountant; de app controleert dat niet.</p>
            {part('ordinary')}{part('reduced')}{part('reduced_second_year')}{part('exempt')}
            {['-1', '-2'].map((n) => <div key={n} className={PAIR}>{part('liquidation_reserve', n)}<Field label="Aangelegd over boekjaar" htmlFor={`${i.id}-year${n}`}><Input id={`${i.id}-year${n}`} name={`reserveYear${n}`} inputMode="numeric" className="text-right" /></Field></div>)}
            {bv && (
              <fieldset className="flex flex-col gap-5 rounded-lg border border-rule p-4">
                <legend className="px-1">Liquiditeitstest</legend>
                <p>Het bestuursorgaan stelt vast dat de vennootschap na de uitkering haar schulden kan blijven betalen, over minstens twaalf maanden. De app beslist dat niet.</p>
                <Field label="Vaststelling van het bestuursorgaan" htmlFor={`${i.id}-text`}><Textarea id={`${i.id}-text`} name="statementText" rows={3} maxLength={5000} /></Field>
                <div className={PAIR}>
                  <Field label="Vastgesteld door" htmlFor={`${i.id}-name`}><Input id={`${i.id}-name`} name="statementName" maxLength={200} /></Field>
                  <Field label="Vastgesteld op" htmlFor={`${i.id}-son`}><Input id={`${i.id}-son`} name="statementOn" type="date" /></Field>
                </div>
              </fieldset>
            )}
          </ActionForm>
        </details>
      )}
      <details data-testid="dividend-documents">
        <summary className="cursor-pointer underline underline-offset-4">{i.report === null ? 'Notulen (ontwerp)' : 'Verslag en notulen (ontwerp)'}</summary>
        <p className="mt-3">Dit zijn ontwerpen. Vul aan wat tussen vierkante haken staat en laat ze nakijken door je accountant of advocaat.</p>
        <ActionForm action={saveDividendDocumentsAction} needs="dividend.save_documents" submit="Teksten bewaren" testId="documents-form" keepValues className="mt-4 flex flex-col gap-5">
          <input type="hidden" name="year" value={year} /><input type="hidden" name="id" value={i.id} />
          {i.report !== null && <Field label="Verslag van het bestuursorgaan" htmlFor={`${i.id}-report`}><Textarea id={`${i.id}-report`} name="report" rows={16} defaultValue={i.report} /></Field>}
          <Field label="Notulen van de algemene vergadering" htmlFor={`${i.id}-minutes`}><Textarea id={`${i.id}-minutes`} name="minutes" rows={16} defaultValue={i.minutes} /></Field>
        </ActionForm>
        <p className="mt-3 flex gap-4">
          {i.report !== null && <a className="underline underline-offset-4" href={`/rapporten/jaareinde/dividend/tekst?jaar=${year}&id=${i.id}&stuk=verslag`} download>Verslag downloaden</a>}
          <a className="underline underline-offset-4" href={`/rapporten/jaareinde/dividend/tekst?jaar=${year}&id=${i.id}&stuk=notulen`} download>Notulen downloaden</a>
        </p>
      </details>
    </section>
  );
}

function Prepare({ v }: { v: DividendView }) {
  return (
    <section className="border-t border-rule py-5">
      <h2 className="mb-4 text-lg">Verdeling klaarzetten</h2>
      <ActionForm key={`${v.date}:${v.legalForm}:${v.netAssets.unavailableCents}:${v.items.length}`} action={createDividendAction} needs="dividend.create_draft" submit="Boeking klaarzetten" testId="dividend-form" keepValues className="flex max-w-3xl flex-col gap-5 text-sm">
        <input type="hidden" name="year" value={v.year} /><input type="hidden" name="date" value={v.date} /><input type="hidden" name="legalForm" value={v.legalForm} />
        <Field label="Dividend, bruto" htmlFor="dv-dividend" hint={v.tests.netAssets ? `Hoogstens ${formatEuro(Math.max(0, v.roomCents))} volgens de nettoactieftest.` : undefined}><Input id="dv-dividend" name="dividend" inputMode="decimal" className="text-right" /></Field>
        <Field label="Niet uitkeerbaar na de verdeling (optioneel)" htmlFor="dv-unavailable" hint="Alleen als de wet of de statuten een ander bedrag geven dan de boeken."><Input id="dv-unavailable" name="unavailable" inputMode="decimal" className="text-right" /></Field>
        {v.reserves.map((r) => (
          <div key={r.id} className={PAIR}>
            <Field label={`Naar ${r.label}`} htmlFor={`to-${r.id}`} hint={`Nu ${formatEuro(r.balanceCents)}.${r.label.startsWith('130') && v.legalReserveProposalCents > 0 ? ` Minstens ${formatEuro(v.legalReserveProposalCents)}: een twintigste van de winst, tot een tiende van het kapitaal.` : ''}`}><Input id={`to-${r.id}`} name={`to-${r.id}`} inputMode="decimal" className="text-right" /></Field>
            <Field label={`Uit ${r.label}`} htmlFor={`from-${r.id}`}><Input id={`from-${r.id}`} name={`from-${r.id}`} inputMode="decimal" className="text-right" /></Field>
          </div>
        ))}
        <p className="text-muted-foreground">Wat je niet verdeelt, blijft overgedragen winst. Een ontbrekende rekening maakt de app aan.</p>
      </ActionForm>
    </section>
  );
}

/** The distribution of the result of a company: Belgium only (BE95). */
export default async function DividendPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const header = (year?: number) => <ReportHeader title={year ? `Dividend, ${year}` : 'Dividend'} description="Verdeel het resultaat over reserves en dividend, met de uitkeringstesten, de roerende voorheffing en ontwerpen van de documenten. Bedragen in EUR." />;
  if ((await getLegalFormProfile(ctx)).ownerCurrentAccount === null) return <div className="max-w-4xl">{header()}<p className="text-sm">Alleen een vennootschap keert een dividend uit.</p></div>;
  const params = await searchParams;
  const year = parseYear(params);
  const c = chosen(params);
  const asked = await getDividend(ctx, { year, ...c.q }).catch((e) => {
    if (e instanceof ServiceError && e.code === 'validation') return e.message;
    throw e;
  });
  const v = typeof asked === 'string' ? await getDividend(ctx, { year }) : asked;
  const error = c.error ?? (typeof asked === 'string' ? asked : null);
  const n = v.netAssets;
  const rows = [
    ['Eigen vermogen volgens de boeken', n.equityCents, 'Alle activa min voorzieningen en schulden.'],
    ['Oprichtingskosten die nog niet zijn afgeschreven', 0 - n.formationCents, 'Tellen niet mee.'],
    ['Kosten van onderzoek en ontwikkeling die nog niet zijn afgeschreven', 0 - n.researchCents, 'Tellen niet mee.'],
    ['Nettoactief', n.netCents, null],
    ['Daarvan niet uitkeerbaar', 0 - Math.max(0, n.unavailableCents), 'Volgens de boeken: kapitaal, onbeschikbare inbreng (111), herwaarderingen, onbeschikbare reserves en kapitaalsubsidies.'],
  ] as const;
  return (
    <div className="max-w-4xl">
      {header(year)}
      <form key={`${year}`} method="get" className="mb-6 flex max-w-3xl flex-col gap-5 text-sm" data-testid="dividend-choices">
        <div className={PAIR}>
          <YearSelect year={year} />
          <Field label="Cijfers en boeking op" htmlFor="dv-date" hint="31 december voor het resultaat van een jaar, of de dag van de beslissing voor een uitkering tijdens het jaar."><Input id="dv-date" name="datum" type="date" defaultValue={v.date} /></Field>
          <Field label="Rechtsvorm" htmlFor="dv-form"><NativeSelect id="dv-form" name="vorm" defaultValue={v.legalForm}>{COMPANY_FORM_CODES.map((f) => <option key={f} value={f}>{COMPANY_FORMS[f].label}</option>)}</NativeSelect></Field>
        </div>
        <Button type="submit" variant="outline" className="self-start">Tonen</Button>
      </form>
      {error && <Alert variant="destructive" className="mb-4"><AlertDescription>{error}</AlertDescription></Alert>}
      <Alert className="mb-4" variant={v.tests.netAssets && v.roomCents <= 0 ? 'destructive' : 'default'} data-testid="dividend-notices"><AlertDescription>{v.notices.map((x) => <p key={x}>{x}</p>)}</AlertDescription></Alert>
      <h2 className="mb-2 text-lg">{v.tests.netAssets ? 'Nettoactieftest' : 'Nettoactief'} op {formatDateNl(v.date)}</h2>
      <Table data-testid="net-assets" className="mb-6">
        <TableBody>
          {rows.map(([label, cents, help]) => (
            <TableRow key={label}><TableCell className="whitespace-normal">{label}{help && <p className="text-sm text-muted-foreground">{help}</p>}</TableCell><TableCell className="text-right align-top"><Money cents={cents === 0 ? 0 : cents} bare /></TableCell></TableRow>
          ))}
          <TableRow><TableCell className="font-medium">Hoogste dividend volgens deze test</TableCell><TableCell className="text-right font-medium"><Money cents={Math.max(0, v.roomCents)} bare /></TableCell></TableRow>
          <TableRow><TableCell className="whitespace-normal">Te verdelen zonder reserves<p className="text-sm text-muted-foreground">Overgedragen winst{v.date.endsWith('-12-31') ? ' met het resultaat van het jaar' : ''}.</p></TableCell><TableCell className="text-right align-top"><Money cents={v.availableCents} bare /></TableCell></TableRow>
        </TableBody>
      </Table>
      {v.tests.liquidity && (
        <p className="mb-6 text-sm" data-testid="liquidity-figures">
          Voor de liquiditeitstest: geldmiddelen en beleggingen <Money cents={n.cashCents} />, vorderingen binnen het jaar <Money cents={n.receivablesCents} />, schulden binnen het jaar <Money cents={n.shortDebtCents} />. Het bestuursorgaan oordeelt zelf, met wat het de komende twaalf maanden verwacht.
        </p>
      )}
      {v.items.map((i) => <Item key={i.id} i={i} year={year} />)}
      {!v.yearClosed && !v.items.some((i) => i.status === 'draft') && <Prepare v={v} />}
      <p className="text-sm text-muted-foreground">Tarieven van de roerende voorheffing nagekeken op {formatDateNl(v.ratesCheckedOn)}.</p>
    </div>
  );
}
