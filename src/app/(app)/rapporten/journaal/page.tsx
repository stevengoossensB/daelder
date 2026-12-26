import type { Metadata } from 'next';
import Link from 'next/link';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { dateParam, numberParam, searchParam, uuidParam } from '@/lib/query-params';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { listLedgerAccounts } from '@/services/ledger-accounts';
import { getLegalFormProfile } from '@/services/legal-form';
import { type JournalEntryView, SOURCE_TYPES, searchJournalEntries } from '@/services/reports';
import { getVatPeriod } from '@/services/vat-period';
import { DateInput, FilterField, FilterForm, Money, NextPageLink, ReportHeader, SourceLink, formatDateNl, param, qs, sourceLabel } from '../shared';

export const metadata: Metadata = { title: 'Journaal' };

/** A purchase, sale or bank transaction with a cost or income account can be spread over two years (BE31). */
const canSpread = (e: JournalEntryView) =>
  ['purchase_document', 'sales_invoice', 'bank_transaction'].includes(e.sourceType) && !e.reversedByEntryId && !e.reversesEntryId && e.lines.some((l) => /^[67]/.test(l.ledgerAccountCode));

export default async function JournalPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  // A period that ends before it starts is ignored as a whole.
  const [from, to] = [dateParam(sp, 'van'), dateParam(sp, 'tot')];
  const [van, tot] = from && to && from > to ? [undefined, undefined] : [from, to];
  const bron = param(sp, 'bron');
  const rekening = uuidParam(sp, 'rekening');
  const q = searchParam(sp);
  const cursor = numberParam(sp, 'cursor', 15);
  const mayAccrue = (await getBookkeepingCountry(ctx)) === 'BE' && (await sessionCan('accrual.create_draft'));
  const [{ items: accounts }, { words }, vatPeriod] = await Promise.all([listLedgerAccounts(ctx, { includeArchived: true }), getLegalFormProfile(ctx), getVatPeriod(ctx)]);
  const withVat = vatPeriod !== 'none';
  const sources = SOURCE_TYPES.filter((s) => withVat || s !== 'vat_return');
  const r = await searchJournalEntries(ctx, {
    ...(van ? { from: van } : {}),
    ...(tot ? { to: tot } : {}),
    ...(bron && (SOURCE_TYPES as readonly string[]).includes(bron) ? { sourceType: bron as (typeof SOURCE_TYPES)[number] } : {}),
    ...(rekening ? { ledgerAccountId: rekening } : {}),
    ...(q ? { search: q } : {}),
    ...(cursor ? { cursor } : {}),
  });
  return (
    <div className="max-w-6xl">
      <ReportHeader title="Journaal" description="Alle journaalposten, nieuwste eerst. Bedragen in EUR." />
      <div className="mb-8">
        <FilterForm testId="journal-filter">
          <FilterField label="Zoeken" htmlFor="q">
            <Input id="q" name="q" defaultValue={q ?? ''} placeholder="Omschrijving" className="w-48" />
          </FilterField>
          <DateInput label="Van" name="van" value={van ?? ''} />
          <DateInput label="Tot" name="tot" value={tot ?? ''} />
          <FilterField label="Bron" htmlFor="bron">
            <NativeSelect id="bron" name="bron" defaultValue={bron ?? ''} className="w-44">
              <option value="">Alle bronnen</option>
              {sources.map((s) => (
                <option key={s} value={s}>
                  {sourceLabel(s, words.privatePayment)}
                </option>
              ))}
            </NativeSelect>
          </FilterField>
          <FilterField label="Rekening" htmlFor="rekening">
            <NativeSelect id="rekening" name="rekening" defaultValue={rekening ?? ''} className="w-56">
              <option value="">Alle rekeningen</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} - {a.name}
                </option>
              ))}
            </NativeSelect>
          </FilterField>
        </FilterForm>
      </div>
      <div className="flex flex-col gap-8" data-testid="journal-list">
        {r.items.length === 0 && <p className="border-t border-rule pt-4 text-sm text-muted-foreground">Geen journaalposten gevonden.</p>}
        {r.items.map((e) => (
          <section key={e.id} className="border-t border-rule pt-3" data-testid="journal-entry-item">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <div>
                <span className="font-semibold tabular-nums">#{e.entryNo}</span> <span className="ml-2">{formatDateNl(e.date)}</span>
                <span className="ml-3 font-semibold">{e.description}</span>
              </div>
              <div className="text-muted-foreground">
                <SourceLink sourceType={e.sourceType} sourceId={e.salesInvoiceId ?? e.purchaseDocumentId ?? e.bankTransactionId} privatePayment={words.privatePayment} />
                {e.reversedByEntryId && <span className="ml-2">(teruggedraaid)</span>}
                {mayAccrue && canSpread(e) && (
                  <Link className="ml-3 underline underline-offset-4" href={`/rapporten/jaareinde/overlopend/nieuw?boeking=${e.id}`}>
                    Over twee jaren verdelen
                  </Link>
                )}
                {e.createdByName && <span className="ml-2 text-xs">door {e.createdByName}</span>}
              </div>
            </div>
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead>Rekening</TableHead>
                  <TableHead className="@max-2xl/main:hidden">Omschrijving</TableHead>
                  {withVat && <TableHead className="w-20 @max-2xl/main:hidden">Btw</TableHead>}
                  <TableHead className="w-28 text-right @max-xl/main:w-24">Debet</TableHead>
                  <TableHead className="w-28 text-right @max-xl/main:w-24">Credit</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {e.lines.map((l) => (
                  <TableRow key={l.lineNo}>
                    <TableCell className="whitespace-normal hyphens-auto">
                      {l.ledgerAccountCode} {l.ledgerAccountName}
                    </TableCell>
                    <TableCell className="whitespace-normal @max-2xl/main:hidden">{l.description}</TableCell>
                    {withVat && <TableCell className="@max-2xl/main:hidden">{l.vatCode}</TableCell>}
                    <TableCell className="text-right">{l.amountCents > 0 ? <Money cents={l.amountCents} bare /> : ''}</TableCell>
                    <TableCell className="text-right">{l.amountCents < 0 ? <Money cents={-l.amountCents} bare /> : ''}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        ))}
      </div>
      {r.nextCursor && <NextPageLink href={`/rapporten/journaal${qs({ van, tot, bron, rekening, q, cursor: r.nextCursor })}`} />}
    </div>
  );
}
