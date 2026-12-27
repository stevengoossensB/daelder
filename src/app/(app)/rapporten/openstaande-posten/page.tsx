import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { dateParam, numberParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { listOpenItems } from '@/services/reports';
import { DateInput, FilterField, FilterForm, Money, NextPageLink, ReportHeader, formatDateNl, param, qs } from '../shared';

export const metadata: Metadata = { title: 'Openstaande posten' };

export default async function OpenItemsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const datum = dateParam(sp, 'datum');
  const soort = param(sp, 'soort');
  const kind = soort === 'debiteuren' ? 'receivable' : soort === 'crediteuren' ? 'payable' : 'all';
  const cursor = numberParam(sp);
  const r = await listOpenItems(ctx, {
    kind,
    ...(datum ? { date: datum } : {}),
    ...(cursor ? { cursor } : {}),
  });
  const documentLink = (i: (typeof r.items)[number]) => (
    <Link className="underline-offset-4 hover:underline" href={i.kind === 'sales_invoice' ? `/verkoop/${i.documentId}` : `/inkoop/${i.documentId}`}>
      {i.number ?? 'Zonder nummer'}
    </Link>
  );
  return (
    <div className="max-w-6xl">
      <ReportHeader title={r.asOf ? `Openstaande posten per ${formatDateNl(r.asOf)}` : 'Openstaande posten'} description={r.asOf ? 'Bedragen in EUR.' : 'Alles wat nu openstaat. Bedragen in EUR.'}>
        <FilterForm>
          <FilterField label="Soort" htmlFor="soort">
            <NativeSelect id="soort" name="soort" defaultValue={soort ?? 'alle'} className="w-56">
              <option value="alle">Debiteuren en crediteuren</option>
              <option value="debiteuren">Debiteuren</option>
              <option value="crediteuren">Crediteuren</option>
            </NativeSelect>
          </FilterField>
          <DateInput label="Peildatum" name="datum" value={r.asOf ?? ''} />
        </FilterForm>
      </ReportHeader>
      <div className="mb-8 grid gap-x-10 gap-y-4 @xl/main:grid-cols-2" data-testid="open-totals">
        <div className="border-t border-rule pt-3">
          <p className="text-sm text-muted-foreground">Debiteuren ({r.receivables.count})</p>
          <p className="condensed text-2xl font-semibold" data-testid="open-receivables">
            <Money cents={r.receivables.totalCents} />
          </p>
          {r.receivables.unallocatedCents !== 0 && (
            <p className="text-xs text-muted-foreground">
              waarvan zonder factuur: <Money cents={r.receivables.unallocatedCents} />
            </p>
          )}
        </div>
        <div className="border-t border-rule pt-3">
          <p className="text-sm text-muted-foreground">Crediteuren ({r.payables.count})</p>
          <p className="condensed text-2xl font-semibold" data-testid="open-payables">
            <Money cents={r.payables.totalCents} />
          </p>
          {r.payables.unallocatedCents !== 0 && (
            <p className="text-xs text-muted-foreground">
              waarvan zonder bon: <Money cents={r.payables.unallocatedCents} />
            </p>
          )}
        </div>
      </div>
      <Table data-testid="open-items">
        <TableHeader>
          <TableRow>
            <TableHead className="@max-3xl/main:hidden">Soort</TableHead>
            <TableHead className="@max-xl/main:hidden">Nummer</TableHead>
            <TableHead>Contact</TableHead>
            <TableHead className="@max-3xl/main:hidden">Datum</TableHead>
            <TableHead className="@max-xl/main:hidden">Vervaldatum</TableHead>
            <TableHead className="@max-xl/main:hidden">Dagen te laat</TableHead>
            <TableHead className="text-right">Openstaand</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {r.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={7} className="text-muted-foreground">
                Niets openstaand.
              </TableCell>
            </TableRow>
          )}
          {r.items.map((i) => (
            <TableRow key={`${i.kind}-${i.documentId}`}>
              <TableCell className="@max-3xl/main:hidden">{i.kind === 'sales_invoice' ? 'Debiteur' : 'Crediteur'}</TableCell>
              <TableCell className="@max-xl/main:hidden">{documentLink(i)}</TableCell>
              <TableCell className="whitespace-normal">
                {i.contactName ?? '-'}
                {/* On a narrow screen number and days overdue move under the contact. */}
                <span className="block text-xs text-muted-foreground @xl/main:hidden">
                  {documentLink(i)}
                  {i.daysOverdue > 0 && <span className="text-destructive">, {i.daysOverdue} dagen te laat</span>}
                </span>
              </TableCell>
              <TableCell className="@max-3xl/main:hidden">{i.documentDate ? formatDateNl(i.documentDate) : '-'}</TableCell>
              <TableCell className="@max-xl/main:hidden">{i.dueDate ? formatDateNl(i.dueDate) : '-'}</TableCell>
              <TableCell className="tabular-nums @max-xl/main:hidden">{i.daysOverdue > 0 ? <Badge variant="destructive">{i.daysOverdue}</Badge> : '0'}</TableCell>
              <TableCell className="text-right">
                <Money cents={i.openCents} bare />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {r.advances && (
        <section className="mt-10 flex max-w-2xl flex-col gap-3" data-testid="advances" aria-labelledby="advances-heading">
          <h2 id="advances-heading" className="text-lg">Nog terug te betalen aan bestuursleden en vrijwilligers</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Persoon</TableHead>
                <TableHead className="text-right">Openstaand</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.advances.people.length === 0 && r.advances.withoutPersonCents === 0 && (
                <TableRow>
                  <TableCell colSpan={2} className="text-muted-foreground">
                    Niets openstaand.
                  </TableCell>
                </TableRow>
              )}
              {r.advances.people.map((p) => (
                <TableRow key={p.contactId}>
                  <TableCell className="whitespace-normal">{p.name}</TableCell>
                  <TableCell className="text-right">
                    <Money cents={p.openCents} bare />
                  </TableCell>
                </TableRow>
              ))}
              {r.advances.withoutPersonCents !== 0 && (
                <TableRow>
                  <TableCell>Zonder persoon</TableCell>
                  <TableCell className="text-right">
                    <Money cents={r.advances.withoutPersonCents} bare />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell>Totaal</TableCell>
                <TableCell className="text-right" data-testid="advances-total">
                  <Money cents={r.advances.totalCents} />
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
          {r.advances.withoutPersonCents !== 0 && <p className="text-sm text-muted-foreground">Het bedrag zonder persoon kun je met een memoriaal over de personen verdelen.</p>}
        </section>
      )}
      {r.nextCursor && <NextPageLink href={`/rapporten/openstaande-posten${qs({ soort, datum, cursor: r.nextCursor })}`} />}
    </div>
  );
}
