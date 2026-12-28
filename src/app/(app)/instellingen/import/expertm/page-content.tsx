import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Money } from '@/components/money';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateNl } from '@/core/sales-invoice';
import { sessionCan } from '@/lib/session';
import { expertmConverterRuns, getExpertmHistory } from '@/services/belgium/expertm-import';
import type { Ctx } from '@/services/context';
import { listLedgerAccounts } from '@/services/ledger-accounts';
import { ExpertmFlow } from './expertm-flow';
import { PaidInvoices } from './paid-invoices';

/** The import page of a Belgian administration: financial years from Expert/M (docs/expertm.md). */
export async function ExpertmImportPage({ ctx }: { ctx: Ctx }) {
  const [history, accounts, converterRuns, canImport] = await Promise.all([getExpertmHistory(ctx), listLedgerAccounts(ctx, { includeArchived: false }), expertmConverterRuns(), sessionCan('expertm.import')]);
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <PageHeader
        title="Boekjaren importeren uit Expert/M"
        description="Neem de vorige boekjaren over uit een back-up van Expert/M Plus: boekingen, klanten, leveranciers en wat nog openstaat."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      {canImport ? <ExpertmFlow imported={history !== null} converterRuns={converterRuns} accounts={accounts.items.map((a) => ({ id: a.id, label: `${a.code} - ${a.name}` }))} /> : <RoleNotice />}
      {history && (
        <>
          <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="imported-years">
            <h2 id="imported-years" className="text-lg">Geïmporteerde boekjaren</h2>
            <Table data-testid="imported-years">
              <TableHeader>
                <TableRow>
                  <TableHead>Boekjaar</TableHead>
                  <TableHead>Periode</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.years.map((y) => (
                  <TableRow key={y.from}>
                    <TableCell>{y.label}</TableCell>
                    <TableCell className="whitespace-normal">{formatDateNl(y.from)} - {formatDateNl(y.to)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <PaidInvoices missing={history.notListed} canImport={canImport} />
          </section>
          <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="vat-history">
            <h2 id="vat-history" className="text-lg">Btw-aangiften uit Expert/M</h2>
            <p className="text-sm text-muted-foreground">Alleen om na te kijken. Deze perioden staan in Daelder niet meer als in te dienen.</p>
            <Table data-testid="vat-history">
              <TableHeader>
                <TableRow>
                  <TableHead>Periode</TableHead>
                  <TableHead className="@max-xl/main:hidden">Datum</TableHead>
                  <TableHead className="@max-xl/main:hidden">Status</TableHead>
                  <TableHead className="text-right">Te betalen (EUR)</TableHead>
                  <TableHead className="text-right">Terug te krijgen (EUR)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.vatReturns.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="text-muted-foreground">In het dossier staan geen btw-aangiften voor deze jaren.</TableCell></TableRow>
                )}
                {history.vatReturns.map((v) => (
                  <TableRow key={v.label}>
                    <TableCell>{v.label}</TableCell>
                    <TableCell className="@max-xl/main:hidden">{v.date ? formatDateNl(v.date) : '-'}</TableCell>
                    <TableCell className="@max-xl/main:hidden">{v.final ? 'Definitief' : 'Niet definitief'}</TableCell>
                    <TableCell className="text-right"><Money cents={v.dueCents} bare /></TableCell>
                    <TableCell className="text-right"><Money cents={v.refundCents} bare /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </>
      )}
    </div>
  );
}
