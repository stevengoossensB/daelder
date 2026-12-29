import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatDateNl } from '@/core/sales-invoice';
import { VAT_ACCOUNT_ROLES } from '@/core/vat-period';
import { allVatCodes } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { getBookkeepingCountry } from '@/services/country';
import { getLegalFormProfile } from '@/services/legal-form';
import { listLedgerAccounts } from '@/services/ledger-accounts';
import { listLedgerImports } from '@/services/ledger-import';
import { getVatPeriod } from '@/services/vat-period';
import { ExpertmImportPage } from './expertm/page-content';
import { ImportFlow } from './import-flow';

const FORMATS: Record<string, string> = { xaf_4_0: 'XAF 4.0', xaf_3_2: 'XAF 3.2', opening_balance: 'Ingevuld' };

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getBookkeepingCountry(await requireSessionCtx())) === 'NL' ? 'Boekhouding importeren (XAF)' : 'Boekjaren importeren uit Expert/M' };
}

export default async function ImportPage() {
  const ctx = await requireSessionCtx();
  // The XAF auditfile is Dutch; a Belgian administration takes its past years from Expert/M (BE57).
  if ((await getBookkeepingCountry(ctx)) !== 'NL') return <ExpertmImportPage ctx={ctx} />;
  const [accounts, vatCodes, imports, vatPeriod, { words }] = await Promise.all([listLedgerAccounts(ctx, { includeArchived: true }), allVatCodes(ctx), listLedgerImports(ctx), getVatPeriod(ctx), getLegalFormProfile(ctx)]);
  const canImport = await sessionCan('ledger_import.confirm');
  return (
    <div className="flex max-w-5xl flex-col gap-8">
      <PageHeader
        title="Boekhouding importeren (XAF)"
        description="Neem de boekhouding van een vorig pakket over uit een auditfile (XAF 3.2 of 4.0): beginbalans, boekingen en openstaande posten."
        actions={<Button variant="outline" nativeButton={false} render={<Link href="/instellingen" />}>Terug naar instellingen</Button>}
      />
      {canImport && (
        <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-rule py-4" aria-labelledby="without-auditfile">
          <div className="flex max-w-2xl flex-col gap-1">
            <h2 id="without-auditfile" className="text-lg">Geen auditfile?</h2>
            <p className="text-sm text-muted-foreground">Begin aan het begin van een boekjaar met de balans van 31 december. Die vul je zelf in, samen met de facturen die nog openstaan.</p>
          </div>
          <Button variant="outline" nativeButton={false} render={<Link href="/instellingen/import/beginbalans" />}>Beginnen met een beginbalans</Button>
        </section>
      )}
      {canImport ? (
        <ImportFlow
          result={words.result}
          withVat={vatPeriod !== 'none'}
          accounts={accounts.items.filter((a) => vatPeriod !== 'none' || !VAT_ACCOUNT_ROLES.has(a.systemRole)).map((a) => ({ id: a.id, label: `${a.code} - ${a.name}` }))}
          vatCodes={vatCodes.map((c) => ({ id: c.id, label: `${c.code} - ${c.name}` }))}
        />
      ) : (
        <RoleNotice />
      )}
      <section className="flex flex-col gap-3 border-t border-rule pt-5" aria-labelledby="prev-imports">
        <h2 id="prev-imports" className="text-lg">Eerdere imports</h2>
        <Table data-testid="previous-imports">
          <TableHeader>
            <TableRow>
              <TableHead>Boekjaar</TableHead>
              <TableHead>Periode</TableHead>
              <TableHead className="@max-xl/main:hidden">Formaat</TableHead>
              <TableHead>Boekingen</TableHead>
              <TableHead className="@max-xl/main:hidden">Geïmporteerd op</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {imports.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="text-muted-foreground">Nog niets geïmporteerd.</TableCell>
              </TableRow>
            )}
            {imports.items.map((i) => (
              <TableRow key={i.id}>
                <TableCell>{i.format === 'opening_balance' ? i.fiscalYear + 1 : i.fiscalYear}</TableCell>
                <TableCell className="whitespace-normal">{i.format === 'opening_balance' ? `Beginbalans per 1 januari ${i.fiscalYear + 1}` : `${formatDateNl(i.periodStart)} - ${formatDateNl(i.periodEnd)}`}</TableCell>
                <TableCell className="@max-xl/main:hidden">{FORMATS[i.format] ?? i.format}</TableCell>
                <TableCell className="tabular-nums">{i.format === 'opening_balance' ? 1 : i.entryCount}</TableCell>
                <TableCell className="@max-xl/main:hidden">{formatDateNl(i.createdAt.slice(0, 10))}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </div>
  );
}
