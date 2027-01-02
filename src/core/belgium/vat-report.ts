import { type Cents } from '../money';
import { type QuarterBooks, type QuarterState, quarterState } from '../quarter-state';
import { type Period, type PeriodLockInput, type ReportLine, type VatReturnInput, assertPeriod, locksCover } from '../reports';
import { type VatComponent, type VatTag } from '../vat';
import { type Grid, type GridTotals, gridContributions, sumGrids } from './grids';
import { type VatPeriod, belgianVatReturnDueDate } from './periods';

/** The Belgian VAT return as a report over journal lines, next to vatReport in ../reports for the Dutch one. */

/** The grids of the periodic VAT return (docs/beslissingen-belgie.md BE2). */
export const GRID_LABELS: Record<Grid, string> = {
  '00': 'Handelingen onderworpen aan een bijzondere regeling of 0%',
  '01': 'Handelingen met 6% btw',
  '02': 'Handelingen met 12% btw',
  '03': 'Handelingen met 21% btw',
  '44': 'Diensten in de EU, btw verschuldigd door de medecontractant',
  '45': 'Handelingen in België, btw verschuldigd door de medecontractant',
  '46': 'Vrijgestelde intracommunautaire leveringen',
  '47': 'Uitvoer, andere vrijgestelde handelingen en handelingen in het buitenland',
  '48': 'Uitgereikte creditnota’s bij 44 en 46',
  '49': 'Uitgereikte creditnota’s bij de andere handelingen',
  '81': 'Aankoop van handelsgoederen, grond- en hulpstoffen',
  '82': 'Aankoop van diensten en diverse goederen',
  '83': 'Aankoop van bedrijfsmiddelen',
  '84': 'Ontvangen creditnota’s bij 86 en 88',
  '85': 'Ontvangen creditnota’s bij de andere aankopen',
  '86': 'Intracommunautaire verwervingen van goederen',
  '87': 'Andere inkomende handelingen met verlegging van btw',
  '88': 'Ontvangen diensten uit de EU met verlegging van btw',
  '54': 'Verschuldigde btw op 01, 02 en 03',
  '55': 'Verschuldigde btw op 86 en 88',
  '56': 'Verschuldigde btw op 87, behalve invoer',
  '57': 'Verschuldigde btw op invoer met verlegging',
  '59': 'Aftrekbare btw',
  '61': 'Btw-regularisaties in het voordeel van de Staat',
  '62': 'Btw-regularisaties in het voordeel van de aangever',
  '63': 'Terug te storten btw op ontvangen creditnota’s',
  '64': 'Terug te krijgen btw op uitgereikte creditnota’s',
};

/** Grids on the form that no booking of the app fills: none since a correction can be entered in 61 and 62 (BE28). */
export const UNSUPPORTED_GRIDS: readonly Grid[] = [];

export interface BelgianVatLine extends ReportLine {
  vatRubric: VatTag;
  vatComponent: VatComponent;
  /** What this line adds to each grid, with the sign of the return. */
  contributions: Partial<Record<Grid, Cents>>;
}

export interface BelgianVatReport extends GridTotals {
  period: Period;
  /** Every line with a tag and a VAT date in the period: the drill-down. */
  lines: BelgianVatLine[];
}

/**
 * The VAT return of a period by VAT date, exact to the cent. The drill-down of each grid adds up to
 * its amount.
 */
export function belgianVatReport(lines: readonly ReportLine[], period: Period): BelgianVatReport {
  assertPeriod(period);
  const selected: BelgianVatLine[] = [];
  for (const l of lines) {
    if (!l.vatRubric || !l.vatComponent || l.vatDate < period.from || l.vatDate > period.to) continue;
    selected.push({ ...l, vatRubric: l.vatRubric, vatComponent: l.vatComponent, contributions: gridContributions(l) });
  }
  selected.sort((a, b) => (a.vatDate !== b.vatDate ? (a.vatDate < b.vatDate ? -1 : 1) : a.entryNo !== b.entryNo ? a.entryNo - b.entryNo : a.lineNo - b.lineNo));
  return { period, ...sumGrids(selected), lines: selected };
}

/** The lines behind one grid, with what each adds to it. */
export function gridDrillDown(report: BelgianVatReport, grid: Grid): (BelgianVatLine & { reportedCents: Cents })[] {
  return report.lines.flatMap((l) => {
    const cents = l.contributions[grid];
    return cents === undefined ? [] : [{ ...l, reportedCents: cents }];
  });
}

// ===== Period status =====

export interface VatPeriodStatus extends VatPeriod {
  /** Entries with VAT lines are refused (period closed after the return). */
  vatLocked: boolean;
  /** Every entry is refused (year closed). */
  fullLocked: boolean;
  vatReturn: VatReturnInput | null;
  returnDueDate: string;
  /** Who closes it: the same rule as closing itself. */
  state: QuarterState;
}

/**
 * Per VAT period of a year (four quarters, twelve months, or a mix in a year in which the business
 * switched): VAT lock, full lock and the VAT return. The counterpart of periodStatus in ../reports.
 */
export function vatPeriodStatus(periods: readonly VatPeriod[], locks: readonly PeriodLockInput[], returns: readonly VatReturnInput[], { imports, start }: Pick<QuarterBooks, 'imports' | 'start'> = { imports: [], start: null }): VatPeriodStatus[] {
  return periods.map((v) => {
    const p = { from: v.start, to: v.end };
    return {
      ...v,
      vatLocked: locksCover(locks.filter((l) => l.kind === 'vat'), p),
      fullLocked: locksCover(locks.filter((l) => l.kind === 'full'), p),
      vatReturn: returns.find((r) => r.periodStart === v.start && r.periodEnd === v.end) ?? null,
      returnDueDate: belgianVatReturnDueDate(v),
      state: quarterState(v, { locks, imports, start, vatStart: null }),
    };
  });
}
