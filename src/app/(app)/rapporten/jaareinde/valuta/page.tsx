import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatFxRateE6 } from '@/lib/fx-rate';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { type CurrencyYear, listCurrencyAccounts, listOpenForeignPurchases } from '@/services/belgium/currency';
import { allLedgerAccounts } from '@/lib/lookups';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { createAccountAction, createMovementAction, createValuationAction, setStatementAction } from './actions';

export const metadata: Metadata = { title: 'Vreemde valuta' };

const PAIR = 'grid gap-5 @2xl/main:grid-cols-2';
const FORM = 'mt-3 flex max-w-2xl flex-col gap-5 text-sm';
const SUMMARY = 'cursor-pointer underline underline-offset-4';
type Option = { value: string; label: string };

function Text({ id, name, label, hint, type, amount }: { id: string; name: string; label: string; hint?: string; type?: string; amount?: boolean }) {
  return <Field label={label} htmlFor={`${id}-${name}`} hint={hint}><Input id={`${id}-${name}`} name={name} type={type} inputMode={amount ? 'decimal' : undefined} className={amount || type === 'date' ? 'max-w-56' : undefined} /></Field>;
}

function Rate({ id, currency }: { id: string; currency: string }) {
  return <div className={PAIR}><Text id={id} name="rate" label="Koers" hint={`Hoeveel ${currency} je krijgt voor 1 euro, bijvoorbeeld 1,0850.`} amount /><Text id={id} name="rateSource" label="Bron van de koers" hint="Bijvoorbeeld ECB of de bank." /></div>;
}

function Account({ a, options }: { a: CurrencyYear['accounts'][number]; options: Option[] }) {
  const loan = a.kind === 'loan';
  return (
    <section className="border-t border-rule py-5" data-testid="currency-account">
      <h2 className="text-lg">{a.name}</h2>
      <p className="text-sm text-muted-foreground">{loan ? 'Lening' : 'Bankrekening'} op {a.ledgerAccount}.</p>
      <p className="my-2 text-sm" data-testid="currency-balance">Saldo aan het einde van het jaar: <Money cents={a.foreignCents} bare /> {a.currency}, in de boeken voor <Money cents={a.costCents} />.</p>
      {a.statement && <p className="text-sm">Afschrift van {formatDateNl(a.statement.date)}: <Money cents={a.statement.foreignCents} bare /> {a.currency}. {a.statement.differenceCents === 0 ? 'Dat klopt.' : <>Verschil: <Money cents={a.statement.differenceCents} bare />.</>}</p>}
      {a.movements.length > 0 && (
        <Table className="mt-3">
          <TableHeader><TableRow><TableHead>Datum</TableHead><TableHead>Omschrijving</TableHead><TableHead className="text-right">{a.currency}</TableHead><TableHead>Koers</TableHead><TableHead className="text-right">EUR</TableHead><TableHead className="text-right">Koersverschil</TableHead><TableHead>Boeking</TableHead></TableRow></TableHeader>
          <TableBody>
            {a.movements.map((m) => (
              <TableRow key={m.id}>
                <TableCell>{formatDateNl(m.date)}</TableCell><TableCell className="whitespace-normal">{m.description}</TableCell>
                <TableCell className="text-right">{m.kind !== 'valuation' && <Money cents={m.foreignCents} bare />}</TableCell>
                <TableCell>{m.rateE6 !== null && `${formatFxRateE6(m.rateE6)} (${m.rateSource})`}</TableCell>
                <TableCell className="text-right"><Money cents={m.euroCents} bare /></TableCell>
                <TableCell className="text-right">{m.realisedCents !== 0 && <Money cents={0 - m.realisedCents} bare />}</TableCell>
                <TableCell>{m.manualEntryId && <Link className="underline underline-offset-4" href={`/memoriaal/${m.manualEntryId}`}>{m.status === 'draft' ? 'Concept' : 'Definitief'}</Link>}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <details className="mt-3 text-sm"><summary className={SUMMARY}>Beweging toevoegen</summary>
        <ActionForm action={createMovementAction} needs="currency.movement" submit="Boeking klaarzetten" className={FORM}>
          <input type="hidden" name="accountId" value={a.id} />
          <div className={PAIR}>
            <Text id={a.id} name="date" label="Datum" type="date" /><Text id={a.id} name="description" label="Omschrijving" />
            <Field label="Richting" htmlFor={`${a.id}-direction`}><NativeSelect id={`${a.id}-direction`} name="direction" defaultValue={loan ? 'out' : 'in'}><option value="in">{loan ? 'Terugbetaald' : 'Ontvangen'}</option><option value="out">{loan ? 'Geleend' : 'Betaald'}</option></NativeSelect></Field>
            <Text id={a.id} name="foreign" label={`Bedrag in ${a.currency}`} amount />
          </div>
          <Field label="Tegenrekening" htmlFor={`${a.id}-counterpart`} hint="Kies een eigen rekening voor een omwisseling. Boek de andere kant bij Bank ook op 580000.">
            <NativeSelect id={`${a.id}-counterpart`} name="counterpart" defaultValue=""><option value="">Kies</option><option value="transfer">Van of naar een eigen rekening (580000)</option>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</NativeSelect>
          </Field>
          <Text id={a.id} name="euro" label="Bedrag in euro" hint="Als de bank dat gaf. Vul anders de koers in. Bij een inkoopstuk is geen van beide nodig." amount />
          <Rate id={a.id} currency={a.currency} />
        </ActionForm>
      </details>
      <details className="mt-3 text-sm"><summary className={SUMMARY}>Saldo op het afschrift</summary>
        <ActionForm action={setStatementAction} needs="currency.statement" submit="Vergelijken" variant="outline" className={FORM}>
          <input type="hidden" name="accountId" value={a.id} />
          <div className={PAIR}><Text id={`${a.id}-s`} name="date" label="Datum" type="date" /><Text id={`${a.id}-s`} name="balance" label={`Saldo in ${a.currency}`} amount /></div>
        </ActionForm>
      </details>
    </section>
  );
}

/** Bank accounts and loans in a foreign currency (BE39). */
export default async function ValutaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getAdministration(ctx)).bookkeepingCountry !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const [v, chart, purchases] = await Promise.all([listCurrencyAccounts(ctx, { year }), allLedgerAccounts(ctx), listOpenForeignPurchases(ctx)]);
  const against = (currency: string): Option[] => [...purchases.filter((p) => p.currency === currency).map((p) => ({ value: `purchase:${p.id}`, label: `Inkoopstuk ${p.label}` })), ...chart.filter((c) => !c.systemRole).map((c) => ({ value: c.id, label: `${c.code} ${c.name}` }))];
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Vreemde valuta, ${year}`} description="Bankrekeningen en leningen in een andere munt. De boekhouding blijft in euro; hier staat het bedrag in de andere munt ernaast. Je vult de bewegingen zelf in: een bankbestand in een andere munt kan de app nog niet lezen.">
        <FilterForm><YearSelect year={year} /></FilterForm>
      </ReportHeader>
      {v.warnings.length > 0 && <Alert className="mb-4"><AlertDescription><ul className="list-disc pl-5">{v.warnings.map((w) => <li key={w}>{w}</li>)}</ul></AlertDescription></Alert>}
      {v.accounts.length > 0 && <p className="mb-4 text-sm" data-testid="currency-realised">Gerealiseerd {v.realisedCents > 0 ? 'koersverlies' : 'koersverschil'} in {year}: <Money cents={Math.abs(v.realisedCents)} />.</p>}
      {v.accounts.map((a) => <Account key={a.id} a={a} options={against(a.currency)} />)}
      {v.valuations.length > 0 && (
        <section className="border-t border-rule py-5">
          <h2 className="text-lg">Waardering op 31 december</h2>
          <p className="text-sm text-muted-foreground">Een verlies per munt gaat naar het resultaat. Een winst blijft op de balans tot ze echt is. Op 1 januari komt de boeking weer terug.</p>
          {v.valuations.map((x) => (
            <div key={x.currency} className="mt-4 text-sm">
              {x.status === 'open' ? (
                <ActionForm key={year} action={createValuationAction} needs="currency.valuation" submit={`${x.currency} waarderen`} variant="outline" className={FORM}><input type="hidden" name="year" value={year} /><input type="hidden" name="currency" value={x.currency} /><Rate id={`v-${x.currency}`} currency={x.currency} /></ActionForm>
              ) : (
                <p>{x.currency}: {(x.netCents ?? 0) < 0 ? 'verlies' : 'winst'} van <Money cents={Math.abs(x.netCents ?? 0)} /> aan {formatFxRateE6(x.rateE6!)} ({x.rateSource}). {x.status === 'draft' ? 'Nog een concept.' : 'Definitief.'}</p>
              )}
            </div>
          ))}
        </section>
      )}
      <details className="border-t border-rule py-5 text-sm" open={v.accounts.length === 0}><summary className="cursor-pointer text-lg">Rekening toevoegen</summary>
        <ActionForm action={createAccountAction} needs="currency.create_account" submit="Toevoegen" testId="currency-form" className={FORM}>
          <div className={PAIR}>
            <Text id="new" name="name" label="Naam" /><Text id="new" name="currency" label="Munt" hint="Drie letters, bijvoorbeeld USD." />
            <Field label="Soort" htmlFor="new-kind"><NativeSelect id="new-kind" name="kind" defaultValue="bank"><option value="bank">Bankrekening</option><option value="loan">Lening die je terugbetaalt</option></NativeSelect></Field>
            <Field label="Grootboekrekening" htmlFor="new-ledger" hint="Leeg: de app maakt een nieuwe rekening."><NativeSelect id="new-ledger" name="ledgerAccountId" defaultValue=""><option value="">Nieuwe rekening</option>{chart.filter((c) => !c.systemRole && (c.type === 'asset' || c.type === 'liability')).map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}</NativeSelect></Field>
          </div>
          <p>Stond er al iets op, dat ook al in de boeken staat? Kies dan die grootboekrekening en vul het beginsaldo in.</p>
          <div className={PAIR}><Text id="new" name="openingDate" label="Datum" type="date" /><Text id="new" name="openingForeign" label="Beginsaldo in de munt" amount /><Text id="new" name="openingEuro" label="Waarde in euro in de boeken" amount /></div>
        </ActionForm>
      </details>
    </div>
  );
}
