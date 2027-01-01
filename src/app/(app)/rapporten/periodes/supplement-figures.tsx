import { Money } from '@/components/money';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { vatQuarterLabel } from '@/components/vat-correction';
import { RUBRIC_LABELS } from '@/core/reports';
import { formatDateNl } from '@/core/sales-invoice';
import { RUBRICS } from '@/core/vat';
import type { QuarterRef } from '@/services/vat-corrections';
import type { SupplementFigures as Figures } from '@/services/vat-supplement';

export const differenceLabel = (cents: number) => (cents < 0 ? 'Terug te krijgen' : 'Te betalen');

export const PAY_LATER = 'Wacht met betalen tot de naheffingsaanslag er is.';

/** An amount for the form in whole euros, with the exact one when that differs. */
function FormAmount({ rounded, exact }: { rounded: number; exact: number }) {
  return (
    <>
      <Money cents={rounded} bare dashZero={exact === 0} />
      {exact !== rounded && (
        <span className="block text-xs text-muted-foreground">
          exact <Money cents={exact} bare className="text-muted-foreground" />
        </span>
      )}
    </>
  );
}

/** What goes on the form of a supplement (B252), and what to know when filing it. `asOf`: today, for a supplement that is not filed yet. */
export function SupplementFigures({ quarter, figures: f, asOf }: { quarter: QuarterRef; figures: Figures; asOf?: string }) {
  const { vatReturn, filedBefore } = f;
  const label = vatQuarterLabel(quarter);
  const cell = 'px-1.5 text-right';
  // A label may break inside a word when nothing else fits: not every browser hyphenates Dutch.
  const text = 'pl-0 whitespace-normal hyphens-auto wrap-anywhere';
  const amount = (rubric: (typeof RUBRICS)[number], of: 'baseCents' | 'vatCents') => <FormAmount rounded={vatReturn.rubrics[rubric].rounded[of]} exact={vatReturn.rubrics[rubric].exact[of]} />;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>Vul op het formulier deze volledige bedragen in, niet de verschillen. Je dient de suppletie zelf in bij Mijn Belastingdienst Zakelijk.</p>
      <Table>
        <caption className="sr-only">Cijfers voor de suppletie over {label}</caption>
        <TableHeader>
          <TableRow>
            <TableHead>Rubriek</TableHead>
            <TableHead className={cell}>Omzet</TableHead>
            <TableHead className={cell}>Btw</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {RUBRICS.filter((r) => r !== '5b').map((r) => (
            <TableRow key={r} data-testid={`supplement-row-${r}`}>
              <TableCell className={text}>
                <span className="font-semibold">{r}</span> {RUBRIC_LABELS[r]}
              </TableCell>
              <TableCell className={cell}>{amount(r, 'baseCents')}</TableCell>
              <TableCell className={cell}>{amount(r, 'vatCents')}</TableCell>
            </TableRow>
          ))}
          <TableRow data-testid="supplement-row-5a">
            <TableCell className={text}>
              <span className="font-semibold">5a</span> {RUBRIC_LABELS['5a']}
            </TableCell>
            <TableCell className={cell} />
            <TableCell className={cell}><FormAmount rounded={vatReturn.due5a.roundedCents} exact={vatReturn.due5a.exactCents} /></TableCell>
          </TableRow>
          <TableRow data-testid="supplement-row-5b">
            <TableCell className={text}>
              <span className="font-semibold">5b</span> {RUBRIC_LABELS['5b']}
            </TableCell>
            <TableCell className={cell} />
            <TableCell className={cell}>{amount('5b', 'vatCents')}</TableCell>
          </TableRow>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colSpan={2} className={text}>Eindtotaal (5a min 5b)</TableCell>
            <TableCell className={cell} data-testid="supplement-total"><Money cents={vatReturn.total.roundedCents} bare /></TableCell>
          </TableRow>
          <TableRow>
            <TableCell colSpan={2} className={text}>Totaalbedrag eerdere btw-aangifte over dit tijdvak</TableCell>
            <TableCell className={cell} data-testid="supplement-prior"><Money cents={f.priorPayableCents} bare /></TableCell>
          </TableRow>
          <TableRow>
            <TableCell colSpan={2} className={text}>{differenceLabel(f.payableCents)}</TableCell>
            <TableCell className={cell} data-testid="supplement-difference"><Money cents={Math.abs(f.payableCents)} bare /></TableCell>
          </TableRow>
        </TableFooter>
      </Table>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        {f.roundingCents !== 0 && (
          <>
            <dt>Afrondingsverschil ({f.roundingCents < 0 ? 'voordeel' : 'nadeel'})</dt>
            <dd className="text-right" data-testid="supplement-rounding"><Money cents={Math.abs(f.roundingCents)} /></dd>
          </>
        )}
        <dt>Uiterlijk indienen</dt>
        <dd className="text-right tabular-nums" data-testid="supplement-due">{formatDateNl(f.dueDate)}</dd>
        <dt>Geen belastingrente bij indienen tot en met</dt>
        <dd className="text-right tabular-nums" data-testid="supplement-interest-free">{formatDateNl(f.interestFreeThrough)}</dd>
      </dl>
      {asOf !== undefined && f.payableCents > 0 && asOf > f.interestFreeThrough && (
        <p data-testid="supplement-interest">De dag tot wanneer indienen geen belastingrente kost, is voorbij. Reken op belastingrente over het bedrag dat je bijbetaalt.</p>
      )}
      <p className="text-muted-foreground">Zag je de fout eerder dan je haar boekte, dan is de uiterste dag ook eerder: acht weken nadat je haar zag.</p>
      {f.rubric3bChanges && (
        <p data-testid="supplement-letter">
          <span className="font-semibold text-warning">Let op.</span> Rubriek 3b verandert. Stuur daarom ook een brief aan het Central Liaison Office van de Belastingdienst.
        </p>
      )}
      {filedBefore && (
        <p data-testid="supplement-filed-before">
          {filedBefore.byObjection ? (
            <>
              <span className="font-semibold text-warning">Let op.</span> Suppletie {filedBefore.supplementNo} over {label} is ingediend op {formatDateNl(filedBefore.filedOn)} en leverde een bedrag op. Een wijziging daarvan gaat met een bezwaar tegen de naheffingsaanslag of teruggaafbeschikking, binnen zes weken.
            </>
          ) : (
            <>Suppletie {filedBefore.supplementNo} over {label} is ingediend op {formatDateNl(filedBefore.filedOn)} en leverde geen bedrag op. Dan dien je een nieuwe suppletie in.</>
          )}
        </p>
      )}
      <p className="text-muted-foreground">
        In twee gevallen vraagt de Belastingdienst een brief in plaats van een suppletie: een verwerving uit een ander EU-land die je in twee landen hebt aangegeven, en de jaarglobalisatie van de margeregeling.
      </p>
    </div>
  );
}
