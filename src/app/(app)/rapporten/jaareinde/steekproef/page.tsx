import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { NativeSelect } from '@/components/ui/native-select';
import { requireSessionCtx } from '@/lib/session';
import { type DocumentReviews, listDocumentReviews } from '@/services/belgium/document-review';
import { getBookkeepingCountry } from '@/services/country';
import { FilterForm, ReportHeader, YearSelect, formatDateNl, parseYear } from '../../shared';
import { startReviewAction } from './actions';

export const metadata: Metadata = { title: 'Steekproef inkoop' };

const FIELDS = { supplier: 'Leverancier', addressee: 'Geadresseerde', number: 'Factuurnummer', date: 'Datum', total: 'Totaal', vat: 'Btw', account: 'Rekening' } as const;
type Item = DocumentReviews['reviews'][number]['items'][number];

const dollars = (cents: number) => `$ ${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
const shown = (field: string, value: string | null) => (value === null ? 'niets' : field === 'date' ? formatDateNl(value) : field === 'total' || field === 'vat' ? value.replace('.', ',') : value);

function Doubt({ item }: { item: Item }) {
  return (
    <li className="border-t py-3" data-testid="review-doubt">
      <Link className="underline underline-offset-4" href={`/inkoop/${item.purchaseDocumentId}`}>{item.supplier ?? 'Zonder leverancier'}{item.invoiceNumber && `, ${item.invoiceNumber}`}</Link>
      {item.status === 'unreadable' && <p>Niet gelezen: {item.error}</p>}
      {item.findings.map((f) => (
        <p key={f.field}>{f.field === 'account' ? `Rekening: geboekt op ${f.booked}, terwijl deze leverancier meestal op ${f.document} staat.` : `${FIELDS[f.field]}: op het stuk staat ${shown(f.field, f.document)}, geboekt is ${shown(f.field, f.booked)}.`}</p>
      ))}
    </li>
  );
}

/** A second reading of a random sample of purchase documents (BE43). */
export default async function SteekproefPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireSessionCtx();
  if ((await getBookkeepingCountry(ctx)) !== 'BE') notFound();
  const year = parseYear(await searchParams);
  const v = await listDocumentReviews(ctx, { year });
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Steekproef inkoop, ${year}`} description="De app trekt willekeurig enkele geboekte stukken, laat AI ze opnieuw lezen en vergelijkt dat met de boeking. Jij kijkt de twijfels na. Er verandert niets aan een boeking."><FilterForm><YearSelect year={year} /></FilterForm></ReportHeader>
      {!v.available ? (
        <p className="border-t border-rule py-5 text-sm" data-testid="review-off">De steekproef staat uit: er is geen sleutel voor een AI-aanbieder ingesteld. Een eigenaar doet dat bij Instellingen, AI-instellingen.</p>
      ) : v.universeSize === 0 ? (
        <p className="border-t border-rule py-5 text-sm">Er zijn in {year} geen geboekte inkoopstukken met een pdf of foto.</p>
      ) : (
        <ActionForm key={year} action={startReviewAction} needs="document_review.start" submit="Steekproef starten" testId="review-form" className="flex max-w-2xl flex-col gap-5 border-t border-rule py-5 text-sm">
          <input type="hidden" name="year" value={year} />
          <p>Geboekte stukken met een pdf of foto: {v.universeSize}. Het model is {v.model}. De gekozen bestanden gaan opnieuw naar de AI-aanbieder, en dat kost geld bij die aanbieder.</p>
          <Field label="Aantal stukken" htmlFor="review-size" hint="De kosten zijn een schatting op basis van eerdere stukken. Het kan een minuut of langer duren.">
            <NativeSelect id="review-size" name="sampleSize" defaultValue={String(v.estimates[0]!.sampleSize)}>
              {v.estimates.map((e) => <option key={e.sampleSize} value={e.sampleSize}>{e.sampleSize} {e.sampleSize === 1 ? 'stuk' : 'stukken'}, {e.usdCents === null ? `ongeveer ${e.inputTokens + e.outputTokens} tokens (prijs van dit model niet bekend)` : `ongeveer ${dollars(e.usdCents)}`}</option>)}
            </NativeSelect>
          </Field>
        </ActionForm>
      )}
      {v.reviews.map((r) => {
        const open = r.items.filter((i) => i.status === 'doubt' || i.status === 'unreadable');
        const ok = r.items.filter((i) => i.status === 'ok');
        const pending = r.items.length - open.length - ok.length;
        return (
          <section key={r.id} className="border-t border-rule py-5 text-sm" data-testid="review">
            <h2 className="text-lg">Steekproef van {formatDateNl(r.createdAt.slice(0, 10))}</h2>
            <p className="mb-3 text-muted-foreground">{r.sampleSize} van {r.universeSize} stukken, {ok.length} in orde{pending > 0 && `, ${pending} niet afgewerkt`}. Gelezen door {r.model}, {r.inputTokens + r.outputTokens} tokens. Trekking {r.seed}.</p>
            {open.length > 0 && <ul>{open.map((i) => <Doubt key={i.purchaseDocumentId} item={i} />)}</ul>}
            {ok.length > 0 && <details className="mt-3"><summary className="cursor-pointer underline underline-offset-4">In orde</summary><ul className="mt-2">{ok.map((i) => <li key={i.purchaseDocumentId}><Link className="underline underline-offset-4" href={`/inkoop/${i.purchaseDocumentId}`}>{i.supplier}{i.invoiceNumber && `, ${i.invoiceNumber}`}</Link></li>)}</ul></details>}
          </section>
        );
      })}
    </div>
  );
}
