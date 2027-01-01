import { Money } from '@/components/money';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { RUBRICS } from '@/core/vat';
import type { VatQuarter } from '@/services/closing';

/** The return of a quarter as the screen shows it. */
export type QuarterFigures = Pick<VatQuarter, 'vatReturn' | 'payableCents' | 'roundingCents' | 'parts'>;

/** What the return of a quarter comes to, in whole euros (B9). */
export function ReturnFigures({ quarter, figures }: { quarter: number; figures: QuarterFigures }) {
  const { vatReturn, roundingCents } = figures;
  if (!vatReturn) return null;
  const payableCents = figures.payableCents ?? 0;
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
      <dt>Verschuldigd (5a)</dt>
      <dd className="text-right"><Money cents={vatReturn.due5a.roundedCents} /></dd>
      <dt>Voorbelasting (5b)</dt>
      <dd className="text-right"><Money cents={vatReturn.input5b.roundedCents} /></dd>
      <dt className="font-medium">{payableCents < 0 ? 'Terug te vragen' : 'Te betalen'} (afgerond)</dt>
      <dd className="text-right font-medium" data-testid={`quarter-payable-${quarter}`}><Money cents={Math.abs(payableCents)} /></dd>
      {roundingCents !== null && roundingCents !== 0 && (
        <>
          <dt className="text-muted-foreground">Afrondingsverschil</dt>
          <dd className="text-right"><Money cents={roundingCents} /></dd>
        </>
      )}
    </dl>
  );
}

const AMOUNTS = [['baseCents', 'omzet', 'base'], ['vatCents', 'btw', 'vat']] as const;

/** The two parts of a return with corrections on earlier quarters (B251): what the quarter itself adds and what they add, and what goes on the form. */
export function ReturnParts({ quarter, figures }: { quarter: number; figures: QuarterFigures }) {
  const { vatReturn, parts } = figures;
  if (!vatReturn || !parts) return null;
  const payableCents = figures.payableCents ?? 0;
  const cell = 'px-1.5 text-right';
  const rows = RUBRICS.flatMap((r) =>
    AMOUNTS.filter(([amount]) => parts[r].quarter[amount] !== 0 || parts[r].corrections[amount] !== 0).map(([amount, word, id]) => (
      <TableRow key={`${r}-${id}`} data-testid={`part-${r}-${id}`}>
        <TableCell className="pl-0 whitespace-normal">
          <span className="font-semibold">{r}</span> {word}
        </TableCell>
        <TableCell className={cell}><Money cents={parts[r].quarter[amount]} bare dashZero /></TableCell>
        <TableCell className={cell}><Money cents={parts[r].corrections[amount]} bare dashZero /></TableCell>
        <TableCell className={cell}><Money cents={vatReturn.rubrics[r].rounded[amount]} bare /></TableCell>
      </TableRow>
    )),
  );
  return (
    <Table className="text-xs" data-testid={`return-parts-${quarter}`}>
      <caption className="sr-only">Aangifte over kwartaal {quarter}, met de correcties op eerdere kwartalen apart</caption>
      <TableHeader>
        <TableRow>
          <TableHead className="text-xs whitespace-normal">Rubriek</TableHead>
          <TableHead className={`${cell} text-xs whitespace-normal`}>Dit kwartaal</TableHead>
          <TableHead className={`${cell} text-xs whitespace-normal`}>Correcties</TableHead>
          <TableHead className={`${cell} text-xs whitespace-normal`}>Aangifte, afgerond</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>{rows}</TableBody>
      <TableFooter>
        <TableRow>
          <TableCell colSpan={3} className="pl-0 whitespace-normal">{payableCents < 0 ? 'Terug te vragen' : 'Te betalen'} (5a min 5b)</TableCell>
          <TableCell className={cell} data-testid={`return-parts-total-${quarter}`}><Money cents={Math.abs(payableCents)} bare /></TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  );
}
