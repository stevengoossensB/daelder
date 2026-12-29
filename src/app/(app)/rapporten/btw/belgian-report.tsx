import Link from 'next/link';
import { Fragment } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type Grid, GRIDS } from '@/core/belgium/grids';
import { type VatPeriodKind, periodsPerYear, vatPeriod, vatPeriodName } from '@/core/belgium/periods';
import { sessionCan } from '@/lib/session';
import { getBelgianVatReport } from '@/services/belgium/reports';
import { type Ctx } from '@/services/context';
import { todayInNetherlands as today } from '@/services/reports';
import { getLegalFormProfile } from '@/services/legal-form';
import { getVatCheck } from '@/services/vat-check';
import { FilterField, FilterForm, Money, NextPageLink, ReportHeader, SourceLink, YearSelect, formatDateNl, param, parseYear, qs } from '../shared';
import { VatCheckLink } from './controle/check-link';

const GRID_SET = new Set<string>(GRIDS);

/** The frames of the form, with the grids the app knows. */
const SECTIONS: { title: string; grids: readonly Grid[] }[] = [
  { title: 'Uitgaande handelingen', grids: ['00', '01', '02', '03', '44', '45', '46', '47', '48', '49'] },
  { title: 'Inkomende handelingen', grids: ['81', '82', '83', '84', '85', '86', '87', '88'] },
  { title: 'Verschuldigde btw', grids: ['54', '55', '56', '57', '61', '63'] },
  { title: 'Aftrekbare btw', grids: ['59', '62', '64'] },
];

/** "k2" or "m5" in the address bar; the current period by default. */
export function selectedPeriod(value: string | undefined, kind: VatPeriodKind): { kind: VatPeriodKind; number: number } | null {
  if (value === 'jaar') return null;
  const m = /^([km])(\d{1,2})$/.exec(value ?? '');
  const chosen: VatPeriodKind = m?.[1] === 'm' ? 'month' : 'quarter';
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= periodsPerYear(chosen)) return { kind: chosen, number: Number(m[2]) };
  return { kind, number: Math.floor((Number(today().slice(5, 7)) - 1) / (12 / periodsPerYear(kind))) + 1 };
}

/** The VAT report of a Belgian administration: grids instead of rubrics, months or quarters. */
export async function BelgianVatReport({ ctx, sp, usual }: { ctx: Ctx; sp: Record<string, string | string[] | undefined>; usual: VatPeriodKind }) {
  const mayCorrect = await sessionCan('vat_correction.create_draft');
  const year = parseYear(sp);
  const selected = selectedPeriod(param(sp, 'periode'), usual);
  const gridParam = param(sp, 'rooster');
  const grid = gridParam && GRID_SET.has(gridParam) ? (gridParam as Grid) : undefined;
  const cursor = param(sp, 'cursor');

  const { words } = await getLegalFormProfile(ctx);
  const report = await getBelgianVatReport(ctx, {
    year,
    ...(selected ? (selected.kind === 'month' ? { month: selected.number } : { quarter: selected.number }) : {}),
    ...(grid ? { drillDown: { grid, ...(cursor && /^\d+$/.test(cursor) ? { cursor } : {}) } } : {}),
  });
  const check = await getVatCheck(ctx, { year, ...(selected ? (selected.kind === 'month' ? { month: selected.number } : { quarter: selected.number }) : {}) });
  const code = selected ? `${selected.kind === 'month' ? 'm' : 'k'}${selected.number}` : 'jaar';
  const base = { jaar: year, periode: code };
  const unsupported = new Set<string>(report.unsupportedGrids);
  const dd = report.drillDown;

  const extra = '@max-3xl/main:hidden';
  const bron = '@max-xl/main:hidden';
  const tight = '@max-xl/main:px-1.5 @max-xl/main:text-xs';

  // The footer keeps one cell per hideable column, so it stays aligned when those are hidden.
  function drillTotal(label: string, cents: number, testId: string) {
    return (
      <TableRow>
        <TableCell colSpan={2} className="whitespace-normal">
          {label}
        </TableCell>
        <TableCell className={bron} />
        <TableCell className={extra} />
        <TableCell className={extra} />
        <TableCell className={extra} />
        <TableCell className="text-right" data-testid={testId}>
          <Money cents={cents} bare />
        </TableCell>
      </TableRow>
    );
  }

  function amountLink(g: Grid) {
    const cents = report.grids[g];
    if (cents === 0) return <Money cents={0} dashZero />;
    const active = dd?.grid === g;
    return (
      <Link
        href={`/rapporten/btw${qs({ ...base, rooster: g })}#drilldown`}
        className={active ? 'bg-mark px-1 py-0.5 text-mark-foreground underline underline-offset-4' : 'underline-offset-4 hover:underline'}
        aria-current={active ? 'true' : undefined}
        data-testid={`grid-${g}`}
      >
        <Money cents={cents} bare className={active ? 'text-mark-foreground' : undefined} />
      </Link>
    );
  }

  const totalRow = (rooster: string, label: string, cents: number, testId: string) => (
    <TableRow data-testid={`grid-row-${rooster}`} className="font-semibold">
      <TableCell className={narrow}>{rooster}</TableCell>
      <TableCell className={`${wrap} ${narrow}`}>{label}</TableCell>
      <TableCell className={`text-right ${narrow}`} data-testid={testId}>
        <Money cents={cents} bare />
      </TableCell>
    </TableRow>
  );

  const periodName = selected ? `${vatPeriodName(selected)} ${year}` : String(year);
  // Months for whoever files monthly, quarters otherwise; an odd choice from a link stays selectable.
  const kinds: VatPeriodKind[] = selected && selected.kind !== usual ? [usual, selected.kind] : [usual];
  const wrap = 'whitespace-normal hyphens-auto';
  const narrow = '@max-xl/main:px-1.5';

  return (
    <div className="max-w-5xl">
      <ReportHeader
        title={`Btw-overzicht, ${periodName}`}
        description={`Per btw-datum, van ${formatDateNl(report.period.from)} tot en met ${formatDateNl(report.period.to)}. Bedragen in EUR, tot op de cent zoals op de aangifte.`}
      >
        <FilterForm testId="vat-filter">
          <YearSelect year={year} />
          <FilterField label="Periode" htmlFor="periode">
            <NativeSelect id="periode" name="periode" defaultValue={code} className="w-40">
              {kinds.flatMap((k) =>
                Array.from({ length: periodsPerYear(k) }, (_, i) => vatPeriod(k, year, i + 1)).map((p) => (
                  <option key={`${k}${p.number}`} value={`${k === 'month' ? 'm' : 'k'}${p.number}`}>
                    {vatPeriodName(p).replace(/^./, (c) => c.toUpperCase())}
                  </option>
                )),
              )}
              <option value="jaar">Heel jaar</option>
            </NativeSelect>
          </FilterField>
        </FilterForm>
        {mayCorrect && (
          <Button variant="outline" nativeButton={false} render={<Link href="/rapporten/btw/regularisatie" />}>
            Btw-regularisatie
          </Button>
        )}
      </ReportHeader>

      <div className="mb-2">
        <VatCheckLink check={check} year={year} period={code} />
      </div>
      {report.notices.length > 0 && (
        <div className="mb-4 flex flex-col gap-2" data-testid="vat-notices">
          {report.notices.map((n) => (
            <Alert key={n.code}>
              <AlertDescription>{n.message}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      <Table data-testid="vat-table" className="@max-xl/main:text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className={`w-16 @max-xl/main:w-8 ${narrow}`}>
              <span className="@max-xl/main:sr-only">Rooster</span>
            </TableHead>
            <TableHead className={narrow}>Omschrijving</TableHead>
            <TableHead className={`w-40 text-right @max-xl/main:w-auto ${narrow}`}>Bedrag</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {SECTIONS.map((section) => (
            <Fragment key={section.title}>
              <TableRow>
                <TableCell colSpan={3} className={`pt-6 text-sm font-medium text-muted-foreground ${narrow}`}>
                  {section.title}
                </TableCell>
              </TableRow>
              {section.grids.map((g) => (
                <TableRow key={g} data-testid={`grid-row-${g}`}>
                  <TableCell className={`font-semibold ${narrow}`}>{g}</TableCell>
                  <TableCell className={`${wrap} ${narrow}`}>
                    {report.labels[g]}
                    {unsupported.has(g) && <span className="ml-2 text-xs text-muted-foreground">vult de app niet in</span>}
                  </TableCell>
                  <TableCell className={`text-right ${narrow}`}>{amountLink(g)}</TableCell>
                </TableRow>
              ))}
              {section.title === 'Verschuldigde btw' && totalRow('XX', 'Totaal verschuldigde btw', report.dueCents, 'vat-due')}
              {section.title === 'Aftrekbare btw' && totalRow('YY', 'Totaal aftrekbare btw', report.deductibleCents, 'vat-deductible')}
            </Fragment>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell className={narrow}>{report.totalCents < 0 ? '72' : '71'}</TableCell>
            <TableCell className={`${wrap} ${narrow}`}>{report.totalCents < 0 ? 'Terug te krijgen van de Staat' : 'Te betalen aan de Staat'}</TableCell>
            <TableCell className={`text-right ${narrow}`} data-testid="vat-total">
              <Money cents={Math.abs(report.totalCents)} bare />
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>

      {dd && (
        <section id="drilldown" className="mt-10 flex flex-col gap-3" aria-labelledby="drill-heading" data-testid="vat-drilldown">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="drill-heading" className="text-lg">
              Rooster {dd.grid}: boekingsregels
            </h2>
            <Link href={`/rapporten/btw${qs(base)}`} className="inline-flex min-h-10 items-center text-sm underline underline-offset-4">
              Sluiten
            </Link>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Btw-datum</TableHead>
                <TableHead>Omschrijving</TableHead>
                <TableHead className={bron}>Bron</TableHead>
                <TableHead className={extra}>Post</TableHead>
                <TableHead className={extra}>Rekening</TableHead>
                <TableHead className={extra}>Code</TableHead>
                <TableHead className="text-right">Bedrag</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {dd.items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={2} className="text-muted-foreground">
                    Geen regels.
                  </TableCell>
                  <TableCell className={bron} />
                  <TableCell className={extra} />
                  <TableCell className={extra} />
                  <TableCell className={extra} />
                  <TableCell />
                </TableRow>
              )}
              {dd.items.map((l) => (
                <TableRow key={`${l.entryId}-${l.lineNo}`} data-testid="drill-line">
                  <TableCell className={tight}>{formatDateNl(l.vatDate)}</TableCell>
                  <TableCell className={`${wrap} ${tight}`}>
                    {l.description ?? l.entryDescription}
                    <span className="block text-muted-foreground @xl/main:hidden">
                      <SourceLink sourceType={l.sourceType} sourceId={l.sourceId} privatePayment={words.privatePayment} />
                    </span>
                  </TableCell>
                  <TableCell className={bron}>
                    <SourceLink sourceType={l.sourceType} sourceId={l.sourceId} privatePayment={words.privatePayment} />
                  </TableCell>
                  <TableCell className={`tabular-nums ${extra}`}>{l.entryNo}</TableCell>
                  <TableCell className={`whitespace-normal ${extra}`}>
                    {l.ledgerAccountCode} {l.ledgerAccountName}
                  </TableCell>
                  <TableCell className={extra}>{l.vatCode}</TableCell>
                  <TableCell className={`text-right ${tight}`}>
                    <Money cents={l.reportedCents} bare />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              {drillTotal('Totaal rooster', dd.totalReportedCents, 'drill-total')}
            </TableFooter>
          </Table>
          {dd.nextCursor && <NextPageLink href={`/rapporten/btw${qs({ ...base, rooster: dd.grid, cursor: dd.nextCursor })}#drilldown`} />}
        </section>
      )}

      <section className="mt-10 flex flex-col gap-3" aria-labelledby="intra-heading" data-testid="intra-listing">
        <h2 id="intra-heading" className="text-lg">
          Intracommunautaire opgave
        </h2>
        <p className="text-sm text-muted-foreground">Goederen (46) en diensten (44) aan btw-plichtige klanten in de EU, met de creditnota’s eraf. Het bestand voor Intervat maak je bij Periodes, nadat de periode is afgesloten.</p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="@max-xl/main:hidden">Land</TableHead>
              <TableHead className="@max-xl/main:pl-0">Btw-nummer</TableHead>
              <TableHead>Klant</TableHead>
              <TableHead>Soort</TableHead>
              <TableHead className="text-right">Bedrag</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.intraListing.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="whitespace-normal text-muted-foreground">
                  Geen leveringen of diensten aan EU-klanten in deze periode.
                </TableCell>
              </TableRow>
            )}
            {report.intraListing.items.map((i, n) => (
              <TableRow key={`${i.contactId ?? 'x'}-${n}`}>
                <TableCell className="@max-xl/main:hidden">{i.countryCode ?? '-'}</TableCell>
                <TableCell className={`@max-xl/main:pl-0 ${tight}`}>{i.vatId ?? <span className="text-destructive">ontbreekt</span>}</TableCell>
                <TableCell className={`${wrap} ${tight}`}>{i.name ?? '-'}</TableCell>
                <TableCell className={tight}>{i.code === 'L' ? 'Goederen' : 'Diensten'}</TableCell>
                <TableCell className={`text-right ${tight}`}>
                  <Money cents={i.amountCents} bare />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          {report.intraListing.items.length > 0 && (
            <TableFooter>
              <TableRow>
                <TableCell className="@max-xl/main:hidden" />
                <TableCell colSpan={3}>Totaal</TableCell>
                <TableCell className="text-right">
                  <Money cents={report.intraListing.totalCents} bare />
                </TableCell>
              </TableRow>
            </TableFooter>
          )}
        </Table>
      </section>
    </div>
  );
}
