import { type Cents } from './money';
import { type Rubric, type VatComponent, type VatTag, RUBRICS } from './vat';

export interface RubricLine {
  amountCents: Cents;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
}

export interface RubricTotals {
  rubrics: Record<Rubric, { baseCents: Cents; vatCents: Cents }>;
  /** 5a: VAT due (1a, 1b, 1c, 1d, 2a, 4a, 4b). */
  due5aCents: Cents;
  /** 5b: input VAT. */
  input5bCents: Cents;
  /** 5a minus 5b: positive is payable. */
  totalCents: Cents;
}

/** Rubrics where revenue and VAT due are credits in the journal; reported positive. */
const SALES_RUBRICS = new Set<VatTag>(['1a', '1b', '1c', '1d', '1e', '3a', '3b', '3c']);
/** Reverse-charge rubrics: the base is a debit (expense), the VAT due a credit. */
const REVERSE_RUBRICS = new Set<VatTag>(['2a', '4a', '4b']);
const DUE_RUBRICS: Rubric[] = ['1a', '1b', '1c', '1d', '2a', '4a', '4b'];

/** Sums journal lines per rubric and component into exact (unrounded) VAT return amounts. */
export function sumByRubric(lines: readonly RubricLine[]): RubricTotals {
  const sums = new Map<string, bigint>();
  for (const l of lines) {
    if (!l.vatRubric || !l.vatComponent) continue;
    const key = `${l.vatRubric}|${l.vatComponent}`;
    sums.set(key, (sums.get(key) ?? 0n) + BigInt(l.amountCents));
  }
  const get = (r: Rubric, c: VatComponent) => sums.get(`${r}|${c}`) ?? 0n;
  const norm = (n: bigint) => (n === 0n ? 0 : Number(n));
  const rubrics = {} as RubricTotals['rubrics'];
  for (const r of RUBRICS) {
    if (SALES_RUBRICS.has(r)) rubrics[r] = { baseCents: norm(-get(r, 'base')), vatCents: norm(-get(r, 'vat')) };
    else if (REVERSE_RUBRICS.has(r)) rubrics[r] = { baseCents: norm(get(r, 'base')), vatCents: norm(-get(r, 'vat')) };
    else rubrics[r] = { baseCents: norm(get(r, 'base')), vatCents: norm(get(r, 'vat')) };
  }
  const due = DUE_RUBRICS.reduce((a, r) => a + BigInt(rubrics[r].vatCents), 0n);
  const input = BigInt(rubrics['5b'].vatCents);
  return { rubrics, due5aCents: norm(due), input5bCents: norm(input), totalCents: norm(due - input) };
}

/**
 * What one journal line contributes to its rubric, with the sign of the VAT return: the drill-down
 * of a rubric adds up to the amount sumByRubric reports for it. Lines without a rubric contribute 0.
 */
export function reportedCents(line: RubricLine): Cents {
  if (!line.vatRubric || !line.vatComponent) return 0;
  const negate = SALES_RUBRICS.has(line.vatRubric) || (REVERSE_RUBRICS.has(line.vatRubric) && line.vatComponent === 'vat');
  const n = negate ? -line.amountCents : line.amountCents;
  return n === 0 ? 0 : n;
}
