import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { NativeSelect } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { RUBRICS, type Rubric } from '@/core/vat';
import { numberParam } from '@/lib/query-params';
import { requireSessionCtx } from '@/lib/session';
import { getAdministration } from '@/services/administration';
import { getLegalFormProfile } from '@/services/legal-form';
import { getVatReport, todayInNetherlands } from '@/services/reports';
import { getVatCheck } from '@/services/vat-check';
import { FilterField, FilterForm, Money, NextPageLink, ReportHeader, SourceLink, YearSelect, formatDateNl, param, parseYear, qs } from '../shared';
import { BelgianVatReport } from './belgian-report';
import { VatCheckLink } from './controle/check-link';

export const metadata: Metadata = { title: 'Btw-overzicht' };

const RUBRIC_SET = new Set<string>(RUBRICS);

function currentQuarter(): number {
  return Math.floor((Number(todayInNetherlands().slice(5, 7)) - 1) / 3) + 1;
}

export default async function BtwPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const ctx = await requireSessionCtx();
  const { bookkeepingCountry, vatPeriod } = await getAdministration(ctx);
  if (bookkeepingCountry === 'BE') return <BelgianVatReport ctx={ctx} sp={sp} usual={vatPeriod === 'month' ? 'month' : 'quarter'} />;
  if (vatPeriod === 'none') {
    const { words } = await getLegalFormProfile(ctx);
    return (
      <div className="max-w-3xl">
        <ReportHeader title="Btw-overzicht" />
        <p className="border-t border-rule pt-4" data-testid="no-vat-returns">
          Deze administratie doet geen btw-aangifte, dus er is geen btw-overzicht. Btw op inkopen staat bij de kosten, die zie je in{' '}
          <Link className="underline underline-offset-4" href="/rapporten/winst-verlies">{words.result.title}</Link>.
        </p>
      </div>
    );
  }
  const year = parseYear(sp);
  const kw = param(sp, 'kwartaal');
  const quarter = kw === 'jaar' ? null : kw && ['1', '2', '3', '4'].includes(kw) ? Number(kw) : currentQuarter();
  const rubricParam = param(sp, 'rubriek');
  const rubric = rubricParam && RUBRIC_SET.has(rubricParam) ? (rubricParam as Rubric) : undefined;
  const component = param(sp, 'onderdeel') === 'vat' ? 'vat' : param(sp, 'onderdeel') === 'base' ? 'base' : undefined;
  const cursor = numberParam(sp);

  const [{ words }, report] = await Promise.all([getLegalFormProfile(ctx), getVatReport(ctx, {
    year,
    ...(quarter ? { quarter } : {}),
    ...(rubric ? { drillDown: { rubric, ...(component ? { component } : {}), ...(cursor ? { cursor } : {}) } } : {}),
  })]);
  const check = await getVatCheck(ctx, { year, ...(quarter ? { quarter } : {}) });
  const base = { jaar: year, kwartaal: quarter ?? 'jaar' };
  const unsupported = new Set<string>(report.unsupportedRubrics);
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

  function amountLink(r: Rubric, c: 'base' | 'vat', cents: number) {
    if (cents === 0) return <Money cents={0} dashZero />;
    const selected = dd?.rubric === r && dd.component === c;
    return (
      <Link
        href={`/rapporten/btw${qs({ ...base, rubriek: r, onderdeel: c })}#drilldown`}
        className={selected ? 'bg-mark px-1 py-0.5 text-mark-foreground underline underline-offset-4' : 'underline-offset-4 hover:underline'}
        aria-current={selected ? 'true' : undefined}
        data-testid={`rubric-${r}-${c}`}
      >
        <Money cents={cents} bare className={selected ? 'text-mark-foreground' : undefined} />
      </Link>
    );
  }

  const periodName = quarter ? `kwartaal ${quarter} ${year}` : String(year);
  const wrap = 'whitespace-normal hyphens-auto';
  const narrow = '@max-xl/main:px-1.5';
  const rubricClass = (r: Rubric) => (dd?.rubric === r && !dd.component ? 'bg-mark px-1 py-0.5 text-mark-foreground' : undefined);

  return (
    <div className="max-w-5xl">
      <ReportHeader
        title={`Btw-overzicht, ${periodName}`}
        description={`Per btw-datum, van ${formatDateNl(report.period.from)} tot en met ${formatDateNl(report.period.to)}. Bedragen in EUR, exact; afronden op hele euro's gebeurt bij het afsluiten.`}
      >
        <FilterForm testId="vat-filter">
          <YearSelect year={year} />
          <FilterField label="Periode" htmlFor="kwartaal">
            <NativeSelect id="kwartaal" name="kwartaal" defaultValue={quarter ? String(quarter) : 'jaar'} className="w-36">
              <option value="1">Kwartaal 1</option>
              <option value="2">Kwartaal 2</option>
              <option value="3">Kwartaal 3</option>
              <option value="4">Kwartaal 4</option>
              <option value="jaar">Heel jaar</option>
            </NativeSelect>
          </FilterField>
        </FilterForm>
      </ReportHeader>

      <div className="mb-2">
        <VatCheckLink check={check} year={year} period={quarter ? `k${quarter}` : 'jaar'} />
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
              <span className="@max-xl/main:sr-only">Rubriek</span>
            </TableHead>
            <TableHead className={narrow}>Omschrijving</TableHead>
            <TableHead className={`w-36 text-right @max-xl/main:w-auto ${narrow}`}>Omzet</TableHead>
            <TableHead className={`w-36 text-right @max-xl/main:w-auto ${narrow}`}>Btw</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {RUBRICS.filter((r) => r !== '5b').map((r) => (
            <TableRow key={r} data-testid={`rubric-row-${r}`}>
              <TableCell className={`font-semibold ${narrow}`}>
                <span className={rubricClass(r)}>{r}</span>
              </TableCell>
              <TableCell className={`${wrap} ${narrow}`}>
                {report.labels[r]}
                {unsupported.has(r) && <span className="ml-2 text-xs text-muted-foreground">niet ondersteund</span>}
              </TableCell>
              <TableCell className={`text-right ${narrow}`}>{amountLink(r, 'base', report.rubrics[r].baseCents)}</TableCell>
              <TableCell className={`text-right ${narrow}`}>{amountLink(r, 'vat', report.rubrics[r].vatCents)}</TableCell>
            </TableRow>
          ))}
          <TableRow data-testid="rubric-row-5a" className="font-semibold">
            <TableCell className={narrow}>5a</TableCell>
            <TableCell className={`${wrap} ${narrow}`}>{report.labels['5a']}</TableCell>
            <TableCell className="text-right" />
            <TableCell className={`text-right ${narrow}`} data-testid="vat-due5a">
              <Money cents={report.due5aCents} bare />
            </TableCell>
          </TableRow>
          <TableRow data-testid="rubric-row-5b">
            <TableCell className={`font-semibold ${narrow}`}>
              <span className={rubricClass('5b')}>5b</span>
            </TableCell>
            <TableCell className={`${wrap} ${narrow}`}>{report.labels['5b']}</TableCell>
            <TableCell className="text-right" />
            <TableCell className={`text-right ${narrow}`} data-testid="vat-input5b">
              {amountLink('5b', 'vat', report.input5bCents)}
            </TableCell>
          </TableRow>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell className={narrow} />
            <TableCell className={`${wrap} ${narrow}`}>{report.totalCents < 0 ? 'Totaal terug te vragen' : 'Totaal te betalen'}</TableCell>
            <TableCell className="text-right" />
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
              Rubriek {dd.rubric}
              {dd.component ? (dd.component === 'base' ? ', omzet' : ', btw') : ''}: boekingsregels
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
              {drillTotal(dd.component ? 'Totaal rubriek' : 'Totaal grondslag en btw', dd.totalReportedCents, 'drill-total')}
              {!dd.component && (
                <>
                  {drillTotal('Waarvan grondslag (omzet)', dd.baseCents, 'drill-base')}
                  {drillTotal('Waarvan btw', dd.vatCents, 'drill-vat')}
                </>
              )}
            </TableFooter>
          </Table>
          {dd.nextCursor && <NextPageLink href={`/rapporten/btw${qs({ ...base, rubriek: dd.rubric, onderdeel: dd.component, cursor: dd.nextCursor })}#drilldown`} />}
        </section>
      )}

      <section className="mt-10 flex flex-col gap-3" aria-labelledby="icp-heading" data-testid="icp-list">
        <h2 id="icp-heading" className="text-lg">
          ICP-lijst (rubriek 3b)
        </h2>
        <p className="text-sm text-muted-foreground">De ICP-opgave doe je zelf bij de Belastingdienst; deze lijst helpt je daarbij.</p>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="@max-xl/main:hidden">Land</TableHead>
              <TableHead className="@max-xl/main:pl-0">Btw-id</TableHead>
              <TableHead>Klant</TableHead>
              <TableHead className="text-right">Diensten</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.icp.items.length === 0 && (
              <TableRow>
                <TableCell colSpan={4} className="whitespace-normal text-muted-foreground">
                  Geen leveringen of diensten aan EU-klanten in deze periode.
                </TableCell>
              </TableRow>
            )}
            {report.icp.items.map((i, n) => (
              <TableRow key={`${i.contactId ?? 'x'}-${n}`}>
                <TableCell className="@max-xl/main:hidden">{i.countryCode ?? '-'}</TableCell>
                <TableCell className={`@max-xl/main:pl-0 ${tight}`}>{i.vatId ?? <span className="text-destructive">ontbreekt</span>}</TableCell>
                <TableCell className={`${wrap} ${tight}`}>{i.name ?? '-'}</TableCell>
                <TableCell className={`text-right ${tight}`}>
                  <Money cents={i.servicesCents} bare />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          {report.icp.items.length > 0 && (
            <TableFooter>
              <TableRow>
                <TableCell className="@max-xl/main:hidden" />
                <TableCell colSpan={2}>Totaal</TableCell>
                <TableCell className="text-right">
                  <Money cents={report.icp.totalCents} bare />
                </TableCell>
              </TableRow>
            </TableFooter>
          )}
        </Table>
      </section>
    </div>
  );
}
