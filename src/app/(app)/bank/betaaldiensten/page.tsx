import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { getPaymentServices } from '@/services/belgium/payment-services';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, Money, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../rapporten/shared';
import { receiptsAction, stripeAction } from './actions';

export const metadata: Metadata = { title: 'Stripe en Pleo' };

const FORM = 'flex max-w-2xl flex-col gap-5 text-sm';
const LINK = 'underline underline-offset-4';
const STATUS = { draft: 'Concept', posted: 'Definitief', reversed: 'Tegengeboekt' } as const;

function Select({ name, label, hint, options, defaultValue = '' }: { name: string; label: string; hint?: string; options: { id: string; code: string; name: string }[]; defaultValue?: string }) {
  return (
    <Field label={label} htmlFor={`stripe-${name}`} hint={hint}>
      <NativeSelect id={`stripe-${name}`} name={name} defaultValue={defaultValue}>
        <option value="">Kies</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.code} {o.name}</option>)}
      </NativeSelect>
    </Field>
  );
}

/** Payouts of Stripe and receipts of Pleo (BE40, BE41). */
export default async function BetaaldienstenPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const [v, chart, codes] = await Promise.all([getPaymentServices(ctx, { year }), allLedgerAccounts(ctx), allVatCodes(ctx)]);
  const open = chart.filter((a) => !a.archived && !a.systemRole);
  const active = codes.filter((c) => !c.archived);
  const clearing = v.stripe.clearingBalanceCents;
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Stripe en Pleo, ${year}`} description="Een uitbetaling van Stripe is een nettobedrag. De app splitst haar in verkopen, terugbetalingen en kosten. Bij Pleo komt elke bon bij haar betaling."><FilterForm><YearSelect year={year} /></FilterForm></ReportHeader>

      <section className="border-t border-rule py-5">
        <h2 className="text-lg">Stripe</h2>
        <p className="my-3 text-sm" data-testid="stripe-clearing">Saldo op {v.stripe.clearingAccount}: <Money cents={clearing} />. {clearing === 0 ? 'Alles is uitbetaald.' : 'Boek de uitbetalingen bij Bank rechtstreeks op deze rekening en maak de concepten definitief. Daarna staat ze op nul.'}</p>
        {v.stripe.payouts.length > 0 && (
          <Table>
            <TableHeader><TableRow><TableHead>Datum</TableHead><TableHead>Uitbetaling</TableHead><TableHead className="text-right">Verkopen</TableHead><TableHead className="text-right">Terugbetaald</TableHead><TableHead className="text-right">Kosten</TableHead><TableHead className="text-right">Netto</TableHead><TableHead>Bank</TableHead><TableHead>Boeking</TableHead></TableRow></TableHeader>
            <TableBody>
              {v.stripe.payouts.map((p) => {
                const sum = (k: 'salesCents' | 'refundsCents' | 'feesCents') => p.entries.reduce((a, e) => a + e[k], 0);
                return (
                  <TableRow key={p.payoutId} data-testid="stripe-payout">
                    <TableCell>{formatDateNl(p.date)}</TableCell><TableCell className="break-all">{p.payoutId}</TableCell>
                    <TableCell className="text-right"><Money cents={sum('salesCents')} bare /></TableCell><TableCell className="text-right"><Money cents={sum('refundsCents')} bare /></TableCell><TableCell className="text-right"><Money cents={sum('feesCents')} bare /></TableCell><TableCell className="text-right"><Money cents={p.netCents} bare /></TableCell>
                    <TableCell>{p.bank === 'found' ? 'Gevonden' : p.bank === 'several' ? 'Meer dan een' : 'Niet gevonden'}</TableCell>
                    <TableCell>{p.entries.map((e) => <Link key={e.manualEntryId} className={`${LINK} block`} href={`/memoriaal/${e.manualEntryId}`}>{STATUS[e.status]}</Link>)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <details className="mt-4" open={v.stripe.payouts.length === 0}>
          <summary className={`${LINK} mb-3 cursor-pointer text-sm`}>Rapport inlezen</summary>
          <ActionForm action={stripeAction} needs="stripe_payout.create_drafts" submit="Concepten klaarzetten" testId="stripe-form" className={FORM} keepValues>
            <p>Staan deze verkopen al als factuur in Daelder? Lees het rapport dan niet in, want dan tellen ze dubbel. De app splitst alleen de btw af die je hier kiest. Zijn er verkopen met een ander tarief, pas die dan aan in het concept.</p>
            <Field label="Rapport van Stripe (csv)" htmlFor="stripe-file" hint="In Stripe: Reporting, Payout reconciliation, Itemized. De kolommen created_utc en reporting_category moeten erin zitten."><Input id="stripe-file" name="file" type="file" accept=".csv" /></Field>
            <div className="grid gap-5 @2xl/main:grid-cols-2">
              <Select name="salesAccountId" label="Omzetrekening" options={open.filter((a) => a.type === 'revenue')} />
              <Select name="salesVatCodeId" label="Btw op de verkopen" hint="De bedragen van Stripe zijn inclusief btw." options={active.filter((c) => c.direction === 'sales')} />
              <Select name="feesAccountId" label="Rekening voor de kosten" options={open.filter((a) => a.type === 'expense')} defaultValue={open.find((a) => a.code === '657000')?.id} />
              <Select name="feesVatCodeId" label="Btw op de kosten" hint="Voorstel: IEUD. Stripe levert vanuit Ierland zonder btw, dus geef je de btw meestal zelf aan. Kijk op de factuur van Stripe of dat klopt." options={active.filter((c) => c.direction === 'purchase' && c.mechanism !== 'charged')} />
            </div>
          </ActionForm>
        </details>
      </section>

      <section className="border-t border-rule py-5">
        <h2 className="text-lg">Pleo</h2>
        <p className="my-3 text-sm">Importeer de export van Pleo (generic, csv of Excel) bij <Link className={LINK} href="/bank">Bank</Link>. Pleo wordt een aparte rekening. Voeg daarna hier de bonnen toe.</p>
        {v.pleo.length > 0 && (
          <Table>
            <TableHeader><TableRow><TableHead>Datum</TableHead><TableHead>Naam</TableHead><TableHead className="text-right">Bedrag</TableHead><TableHead>Bonnummer</TableHead><TableHead>Bon</TableHead></TableRow></TableHeader>
            <TableBody>
              {v.pleo.map((p) => (
                <TableRow key={p.bankTransactionId} data-testid="pleo-payment">
                  <TableCell>{formatDateNl(p.date)}</TableCell><TableCell className="whitespace-normal">{p.name}</TableCell><TableCell className="text-right"><Money cents={p.amountCents} bare /></TableCell><TableCell>{p.receiptNumber}</TableCell>
                  <TableCell>{p.purchaseDocumentId ? <Link className={LINK} href={`/inkoop/${p.purchaseDocumentId}`}>{p.purchaseStatus === 'draft' ? 'Concept' : 'Geboekt'}</Link> : p.amountCents < 0 ? 'Ontbreekt' : ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {v.pleo.length > 0 && (
          <ActionForm action={receiptsAction} needs="pleo_receipt.attach" submit="Bonnen toevoegen" variant="outline" testId="pleo-form" className={`${FORM} mt-4`}>
            <Field label="Bonnen" htmlFor="pleo-files" hint="Kies de bestanden uit de download van Pleo, samen tot 20 MB. De naam begint met het bonnummer."><Input id="pleo-files" name="files" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" /></Field>
          </ActionForm>
        )}
      </section>
    </div>
  );
}
