import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionForm } from '@/components/action-form';
import { Field } from '@/components/form-bits';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { mailtoLink } from '@/core/document-request';
import { formatEuro } from '@/core/money';
import { type SearchParams, param, uuidParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { type PaymentWithoutDocument, listPaymentsWithoutDocument } from '@/services/payment-documents';
import { FilterField, FilterForm, Money, NextPageLink, ReportHeader, YearSelect, formatDateNl, parseYear, qs } from '../shared';
import { attachAction, detachAction } from './actions';

export const metadata: Metadata = { title: 'Betalingen zonder bon' };

function Payment({ t, documented }: { t: PaymentWithoutDocument; documented: boolean }) {
  const name = t.counterpartyName ?? 'Onbekende tegenpartij';
  return (
    <li className="flex flex-col gap-2 border-b py-3 text-sm wrap-anywhere" data-testid="payment">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{formatDateNl(t.date)}</span>
          <span className="font-semibold">{name}</span>
          {t.deductedVatCents > 0 && <Badge variant="destructive">Btw afgetrokken: {formatEuro(t.deductedVatCents)}</Badge>}
        </p>
        <Money cents={t.amountCents} />
      </div>
      <p className="text-muted-foreground">{t.accounts.join(', ')}{t.description && `: ${t.description}`}</p>
      {documented ? (
        t.documents.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center justify-between gap-2">
            <a className="underline underline-offset-4" href={`/rapporten/zonder-bon/bestand/${d.id}`} download>{d.filename}</a>
            <ActionForm action={detachAction} needs="payment_document.detach" submit="Loskoppelen" variant="outline">
              <input type="hidden" name="id" value={d.id} />
            </ActionForm>
          </div>
        ))
      ) : (
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <details>
            <summary className="cursor-pointer underline underline-offset-4">Bon toevoegen</summary>
            <ActionForm action={attachAction} needs="payment_document.attach" submit="Toevoegen" className="mt-3 flex max-w-xl flex-col gap-3" testId="attach-form">
              <input type="hidden" name="id" value={t.id} />
              <Field label="Bestand" htmlFor={`file-${t.id}`} hint="Een pdf, foto of e-factuur, tot 20 MB. De boeking verandert niet.">
                <Input id={`file-${t.id}`} name="file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,.heic,.xml" />
              </Field>
            </ActionForm>
          </details>
          <details>
            <summary className="cursor-pointer underline underline-offset-4">Factuur opvragen</summary>
            <div className="mt-3 flex max-w-xl flex-col gap-3" data-testid="request">
              <p className="text-muted-foreground">
                {t.request.to ? `Aan ${t.request.to}.` : 'Er is geen contact met dit rekeningnummer en een mailadres. Vul het adres zelf in.'} Daelder verstuurt niets: je mailprogramma opent met deze tekst.
              </p>
              <p className="font-semibold">{t.request.subject}</p>
              <p className="whitespace-pre-line">{t.request.body}</p>
              <p><a className="underline underline-offset-4" href={mailtoLink(t.request.to, t.request)}>Openen in je mailprogramma</a></p>
            </div>
          </details>
        </div>
      )}
    </li>
  );
}

/** The payments behind the point "without a document" of the yearly check, for both countries (BE73). */
export default async function ZonderBonPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const quarter = ['1', '2', '3', '4'].includes(param(sp, 'kwartaal') ?? '') ? Number(param(sp, 'kwartaal')) : undefined;
  const documented = param(sp, 'met') === '1';
  const list = await listPaymentsWithoutDocument(ctx, { year, quarter, documented, cursor: uuidParam(sp) });
  const period = { jaar: year, kwartaal: quarter };
  return (
    <div className="max-w-4xl">
      <ReportHeader title={`Betalingen ${documented ? 'met toegevoegde bon' : 'zonder bon'}, ${year}${quarter ? `, kwartaal ${quarter}` : ''}`} description="Betalingen die rechtstreeks vanaf de bank als kost zijn geboekt. Kosten zonder eigen bon, zoals bankkosten, tellen niet mee.">
        <FilterForm>
          <YearSelect year={year} />
          <FilterField label="Periode" htmlFor="kwartaal">
            <NativeSelect id="kwartaal" name="kwartaal" defaultValue={quarter ? String(quarter) : ''} className="w-36">
              <option value="">Heel het jaar</option>
              {[1, 2, 3, 4].map((q) => <option key={q} value={q}>Kwartaal {q}</option>)}
            </NativeSelect>
          </FilterField>
          {documented && <input type="hidden" name="met" value="1" />}
        </FilterForm>
      </ReportHeader>
      <p className="mb-4" data-testid="without-document">
        {list.count === 0 ? 'Bij elke betaling in deze periode zit een bon.' : <>{list.count === 1 ? '1 betaling' : `${list.count} betalingen`} zonder bon, samen <strong>{formatEuro(list.totalCents)}</strong>.</>}{' '}
        {documented ? (
          <Link className="underline underline-offset-4" href={`/rapporten/zonder-bon${qs(period)}`}>Toon die zonder bon</Link>
        ) : (
          list.documentedCount > 0 && <Link className="underline underline-offset-4" href={`/rapporten/zonder-bon${qs({ ...period, met: 1 })}`}>Toon {list.documentedCount} met toegevoegde bon</Link>
        )}
      </p>
      <ul className="border-t border-rule">
        {list.items.map((t) => <Payment key={t.id} t={t} documented={documented} />)}
      </ul>
      {list.nextCursor && <NextPageLink href={`/rapporten/zonder-bon${qs({ ...period, met: documented ? 1 : null, cursor: list.nextCursor })}`} />}
    </div>
  );
}
