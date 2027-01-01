import Link from 'next/link';
import { Money } from '@/components/money';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { hasPrivateBooking } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { formatDateNl } from '@/core/sales-invoice';
import { today } from '@/core/today';
import { allLedgerAccounts } from '@/lib/lookups';
import { sessionCan } from '@/lib/session';
import type { Ctx } from '@/services/context';
import { listPeople } from '@/services/advances';
import { getJournalEntry } from '@/services/journal';
import { getLegalFormProfile } from '@/services/legal-form';
import { listPartners } from '@/services/partners';
import type { PurchaseDocument } from '@/services/purchases';
import { getBookkeepingCountry } from '@/services/country';
import { isAssetAccountCode } from '@/core/belgium/fixed-assets';
import { getVatPeriod } from '@/services/vat-period';
import { ImportedBadge } from '@/components/imported-badge';
import { CorrectionNote, ReversedAsCorrection } from '@/components/vat-correction';
import { isImportedPurchase } from '@/lib/imported';
import { TitleRow } from '../../verkoop/title-row';
import { TotalRow, Totals } from '../../verkoop/totals';
import { PurchaseStatusBadge } from '../status-badge';
import { WarningList } from '../warning-list';
import { BookedActions } from './booked-actions';
import { formatFxRateE6 } from '@/lib/fx-rate';

export async function FinalView({ ctx, doc, preview }: { ctx: Ctx; doc: PurchaseDocument; preview: React.ReactNode }) {
  const [entry, accounts, profile, vatPeriod, country, partners, people] = await Promise.all([
    doc.journalEntryId ? getJournalEntry(ctx, doc.journalEntryId) : Promise.resolve(null),
    allLedgerAccounts(ctx, true),
    getLegalFormProfile(ctx),
    getVatPeriod(ctx),
    getBookkeepingCountry(ctx),
    listPartners(ctx),
    listPeople(ctx),
  ]);
  const withVat = vatPeriod !== 'none';
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const isAsset = country === 'BE' && doc.status === 'booked' && doc.lines.some((l) => isAssetAccountCode(accountById.get(l.ledgerAccountId)?.code ?? ''));
  const foreign = doc.currency !== 'EUR';
  const [mayPay, mayUndoPayment, mayReverse, mayAddAsset] = await Promise.all([sessionCan('purchase_document.private_payment'), sessionCan('purchase_document.reverse_private_payment'), sessionCan('purchase_document.reverse'), sessionCan('fixed_asset.create')]);
  const mayAccrue = country === 'BE' && (await sessionCan('accrual.create_draft'));

  return (
    <div className="flex max-w-7xl flex-col gap-5">
      <TitleRow title={`Inkoop ${doc.invoiceNumber ?? ''}`.trim()} description={`Leverancier: ${doc.contactName ?? '-'}`}>
        <span className="flex gap-1" data-testid="purchase-status"><PurchaseStatusBadge status={doc.status === 'reversed' ? 'reversed' : 'booked'} paid={doc.paid} />{isImportedPurchase(doc) && <ImportedBadge />}</span>
      </TitleRow>
      {doc.status === 'reversed' && (
        <Alert data-testid="reversed-notice">
          <AlertDescription>
            <p>
              Dit stuk is tegengeboekt.{' '}
              {doc.replacedById && <>Het vervangende concept staat <Link className="underline" href={`/inkoop/${doc.replacedById}`}>hier</Link>.</>}
            </p>
            {doc.reversalCorrectsQuarter && <ReversedAsCorrection quarter={doc.reversalCorrectsQuarter} />}
          </AlertDescription>
        </Alert>
      )}
      {doc.replacesId && (
        <Alert>
          <AlertDescription>Dit stuk vervangt een tegengeboekt stuk: <Link className="underline" href={`/inkoop/${doc.replacesId}`}>bekijk het origineel</Link>.</AlertDescription>
        </Alert>
      )}
      {doc.correctsQuarter && <CorrectionNote quarter={doc.correctsQuarter} />}
      <div className="grid gap-8 @4xl/main:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div>{preview}</div>
        <div className="flex min-w-0 flex-col gap-6">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-rule pt-4 @2xl/main:grid-cols-3">
            <div><dt className="text-muted-foreground">Factuurnummer</dt><dd>{doc.invoiceNumber ?? '-'}</dd></div>
            <div><dt className="text-muted-foreground">Datum</dt><dd>{doc.invoiceDate ? formatDateNl(doc.invoiceDate) : '-'}</dd></div>
            <div><dt className="text-muted-foreground">Leverdatum</dt><dd>{doc.deliveryDate ? formatDateNl(doc.deliveryDate) : '-'}</dd></div>
            <div><dt className="text-muted-foreground">Vervaldatum</dt><dd>{doc.dueDate ? formatDateNl(doc.dueDate) : '-'}</dd></div>
            {foreign && <div><dt className="text-muted-foreground">Valuta en koers</dt><dd>{doc.currency} {doc.fxRateE6 ? formatFxRateE6(doc.fxRateE6) : ''}</dd></div>}
            <div className="col-span-2 @2xl/main:col-span-3"><dt className="text-muted-foreground">Omschrijving</dt><dd>{doc.description ?? '-'}</dd></div>
          </dl>

          <Table data-testid="purchase-lines">
            <TableHeader>
              <TableRow>
                <TableHead>Omschrijving</TableHead>
                <TableHead className="max-md:hidden">Rekening</TableHead>
                {withVat && <TableHead className="max-md:hidden">Btw</TableHead>}
                {foreign && <TableHead className="text-right">{doc.currency}</TableHead>}
                <TableHead className="text-right">{withVat ? 'Bedrag' : 'Bedrag incl. btw'} (EUR)</TableHead>
                {withVat && <TableHead className="text-right">Btw (EUR)</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {doc.lines.map((l) => {
                const a = accountById.get(l.ledgerAccountId);
                return (
                  <TableRow key={l.id} data-testid="purchase-line">
                    <TableCell className="whitespace-normal">{l.description}{withVat && l.documentLineCount > 1 && <span className="block text-xs text-muted-foreground">Staat voor {l.documentLineCount} regels van het stuk.</span>}</TableCell>
                    <TableCell className="whitespace-normal max-md:hidden">{a ? `${a.code} ${a.name}` : ''}</TableCell>
                    {withVat && <TableCell className="max-md:hidden">{l.vatCode}</TableCell>}
                    {foreign && <TableCell className="text-right tabular-nums">{l.foreignAmountCents === null ? '' : formatEuro(l.foreignAmountCents).replace('EUR', doc.currency)}</TableCell>}
                    <TableCell className="text-right tabular-nums">{l.amountCents === null ? '' : <Money cents={l.amountCents} bare />}</TableCell>
                    {withVat && <TableCell className="text-right tabular-nums">{l.vatCents === null ? '' : <Money cents={l.vatCents} bare />}</TableCell>}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          <Totals data-testid="purchase-totals">
            {withVat && <TotalRow label="Subtotaal">{doc.subtotalCents === null ? '' : <Money cents={doc.subtotalCents} bare />}</TotalRow>}
            {withVat && <TotalRow label="Btw">{doc.vatCents === null ? '' : <Money cents={doc.vatCents} bare />}</TotalRow>}
            <TotalRow label="Totaal" total>{doc.totalCents === null ? '' : <Money cents={doc.totalCents} bare />}</TotalRow>
            <TotalRow label="Openstaand" testId="open-amount">{doc.paid ? 'Betaald' : <Money cents={doc.openCents ?? 0} bare />}</TotalRow>
          </Totals>

          <WarningList warnings={doc.warnings} />

          <BookedActions id={doc.id} canPay={mayPay && (profile.advancesAccount !== null || hasPrivateBooking(profile)) && doc.status === 'booked' && (doc.openCents ?? 0) > 0} privatePaidLabel={profile.words.privatePaid} partners={partners.items.map((p) => ({ id: p.id, name: p.name }))} advance={people ? { people: people.map((p) => ({ id: p.id, name: p.name })), date: doc.invoiceDate ?? today(), hasVat: withVat && !!doc.vatCents } : null} canUndoPayment={mayUndoPayment && doc.privatePaymentEntryIds.length > 0} reversal={mayReverse && doc.reversal ? { date: doc.reversal.date, notice: doc.reversal.notice, correctsQuarter: doc.reversal.correctsQuarter } : null} today={today()} />
          {mayAccrue && doc.status === 'booked' && doc.journalEntryId && <div><Link className="inline-flex min-h-10 items-center underline underline-offset-4" href={`/rapporten/jaareinde/overlopend/nieuw?boeking=${doc.journalEntryId}`}>Over twee jaren verdelen</Link></div>}
          {isAsset && mayAddAsset && <div><Link className="inline-flex min-h-10 items-center underline underline-offset-4" href={`/rapporten/jaareinde/activa/nieuw?inkoop=${doc.id}`}>Toevoegen aan het activaregister</Link></div>}
          <div><Link className="inline-flex min-h-10 items-center underline underline-offset-4" href="/inkoop">Terug naar inkoop</Link></div>
        </div>
      </div>

      {entry && (
        <section className="mt-4 flex flex-col gap-2">
          <h2 className="text-lg font-semibold">Journaalpost</h2>
          <p className="text-sm text-muted-foreground">Boeking {entry.entryNo} van {formatDateNl(entry.date)}{entry.createdByName ? ` door ${entry.createdByName}` : ''}: {entry.description}</p>
          <Table data-testid="journal-entry">
            <TableHeader>
              <TableRow>
                <TableHead>Rekening</TableHead>
                <TableHead className="text-right">Debet (EUR)</TableHead>
                <TableHead className="text-right">Credit (EUR)</TableHead>
                {withVat && <TableHead className="max-md:hidden">Rubriek</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {entry.lines.map((l) => {
                const a = accountById.get(l.ledgerAccountId);
                return (
                  <TableRow key={l.lineNo} data-testid="journal-line">
                    <TableCell className="whitespace-normal">{a ? `${a.code} ${a.name}` : l.ledgerAccountId}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.amountCents > 0 ? <Money cents={l.amountCents} bare /> : ''}</TableCell>
                    <TableCell className="text-right tabular-nums">{l.amountCents < 0 ? <Money cents={-l.amountCents} bare /> : ''}</TableCell>
                    {withVat && <TableCell className="max-md:hidden">{l.vatRubric ?? ''}</TableCell>}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
