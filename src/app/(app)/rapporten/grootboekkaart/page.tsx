import type { Metadata } from 'next';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { numberParam, uuidParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { listLedgerAccounts } from '@/services/ledger-accounts';
import { getLegalFormProfile } from '@/services/legal-form';
import { getLedgerAccountStatement } from '@/services/reports';
import { FilterField, FilterForm, LedgerViewField, LedgerViewNote, Money, NextPageLink, ReportHeader, SourceLink, YearSelect, formatDateNl, ledgerViewParam, parseLedgerView, parseYear, qs } from '../shared';

export const metadata: Metadata = { title: 'Grootboekkaart' };

export default async function LedgerCardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const year = parseYear(sp);
  const view = parseLedgerView(sp);
  const [{ items: accounts }, { words }] = await Promise.all([listLedgerAccounts(ctx, { includeArchived: true }), getLegalFormProfile(ctx)]);
  // Only an account of this administration: the service refuses any other.
  const rekening = uuidParam(sp, 'rekening');
  const accountId = accounts.find((a) => a.id === rekening)?.id;
  const cursor = numberParam(sp);
  const st = accountId ? await getLedgerAccountStatement(ctx, { ledgerAccountId: accountId, year, view, ...(cursor ? { cursor } : {}) }) : null;
  const wide = '@max-xl/main:hidden';
  const wider = '@max-3xl/main:hidden';
  return (
    <div className="max-w-6xl">
      <ReportHeader title={`Grootboekkaart, ${year}`} description="Alle boekingen op een rekening met het lopende saldo (debet positief). Bedragen in EUR.">
        <FilterForm testId="ledger-filter">
          <FilterField label="Rekening" htmlFor="rekening">
            <NativeSelect id="rekening" name="rekening" defaultValue={accountId ?? ''} className="w-64">
              <option value="">Kies een rekening</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} - {a.name}
                </option>
              ))}
            </NativeSelect>
          </FilterField>
          <YearSelect year={year} />
          <LedgerViewField view={view} />
        </FilterForm>
      </ReportHeader>
      {!st && <p className="border-t border-rule pt-4 text-sm text-muted-foreground">Kies een rekening om de kaart te zien.</p>}
      {st && (
        <>
          <h2 className="mb-3 text-lg">
            {st.account.code} {st.account.name}
          </h2>
          <Table data-testid="ledger-card">
            <TableHeader>
              <TableRow>
                <TableHead className={wide}>Datum</TableHead>
                <TableHead className={wider}>Post</TableHead>
                <TableHead className={wider}>Bron</TableHead>
                <TableHead>Omschrijving</TableHead>
                <TableHead className={`text-right ${wide}`}>Debet</TableHead>
                <TableHead className={`text-right ${wide}`}>Credit</TableHead>
                <TableHead className="text-right">Saldo</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow className="font-semibold">
                <TableCell className={wide} />
                <TableCell className={wider} />
                <TableCell className={wider} />
                <TableCell className="whitespace-normal">Beginsaldo {formatDateNl(st.period.from)}</TableCell>
                <TableCell className={`text-right ${wide}`} />
                <TableCell className={`text-right ${wide}`} />
                <TableCell className="text-right" data-testid="ledger-opening">
                  <Money cents={st.openingBalanceCents} bare />
                </TableCell>
              </TableRow>
              {st.items.map((l) => (
                <TableRow key={`${l.entryId}-${l.lineNo}`}>
                  <TableCell className={wide}>{formatDateNl(l.date)}</TableCell>
                  <TableCell className={`tabular-nums ${wider}`}>{l.entryNo}</TableCell>
                  <TableCell className={wider}>
                    <SourceLink sourceType={l.sourceType} sourceId={l.sourceId} privatePayment={words.privatePayment} />
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {l.description ?? l.entryDescription}
                    {/* On a narrow screen date, source and amount move under the description. */}
                    <span className="block text-xs text-muted-foreground @xl/main:hidden">
                      {formatDateNl(l.date)}, <SourceLink sourceType={l.sourceType} sourceId={l.sourceId} privatePayment={words.privatePayment} />, {l.amountCents > 0 ? 'debet' : 'credit'} <Money cents={Math.abs(l.amountCents)} bare />
                    </span>
                  </TableCell>
                  <TableCell className={`text-right ${wide}`}>{l.amountCents > 0 ? <Money cents={l.amountCents} bare /> : ''}</TableCell>
                  <TableCell className={`text-right ${wide}`}>{l.amountCents < 0 ? <Money cents={-l.amountCents} bare /> : ''}</TableCell>
                  <TableCell className="text-right">
                    <Money cents={l.balanceCents} bare />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className={wide} />
                <TableCell className={wider} />
                <TableCell className={wider} />
                <TableCell className="whitespace-normal">Totaal en eindsaldo</TableCell>
                <TableCell className={`text-right ${wide}`}>
                  <Money cents={st.debitCents} bare />
                </TableCell>
                <TableCell className={`text-right ${wide}`}>
                  <Money cents={st.creditCents} bare />
                </TableCell>
                <TableCell className="text-right" data-testid="ledger-closing">
                  <Money cents={st.closingBalanceCents} bare />
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
          <LedgerViewNote
            view={view}
            closingEntries={st.closingEntries}
            otherHref={`/rapporten/grootboekkaart${qs({ rekening: accountId, jaar: year, weergave: view === 'as_booked' ? undefined : 'geboekt' })}`}
          >
            {st.earlierYearsResult && (
              <>
                Uit eerdere jaren die nog niet waren afgesloten staat hier nog <Money cents={st.earlierYearsResult.closingBalanceCents} /> op; dat telt niet mee en staat in de kolommenbalans op een eigen regel.{' '}
              </>
            )}
          </LedgerViewNote>
          {st.nextCursor && <NextPageLink href={`/rapporten/grootboekkaart${qs({ rekening: accountId, jaar: year, weergave: ledgerViewParam(view), cursor: st.nextCursor })}`} />}
        </>
      )}
    </div>
  );
}
