import { type Cents } from '../money';
import { type VatComponent, type VatTag } from '../vat';

/** The grids of the Belgian periodic VAT return that the ledger fills, in the order of the form. */
export const GRIDS = [
  '00', '01', '02', '03', '44', '45', '46', '47', '48', '49',
  '81', '82', '83', '84', '85', '86', '87', '88',
  '54', '55', '56', '57', '61', '63',
  '59', '62', '64',
] as const;
export type Grid = (typeof GRIDS)[number];

/** VAT the business owes (total XX on the form). */
export const DUE_GRIDS = ['54', '55', '56', '57', '61', '63'] as const satisfies readonly Grid[];
/** VAT the business gets back (total YY on the form). */
export const DEDUCTIBLE_GRIDS = ['59', '62', '64'] as const satisfies readonly Grid[];

export interface TaggedLine {
  amountCents: Cents;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
  /** Code of the ledger account: decides between 81, 82 and 83 for a purchase. */
  accountCode?: string | null;
}

export interface GridTotals {
  /** Exact amounts in cents, positive as on the return. */
  grids: Record<Grid, Cents>;
  /** XX: 54 + 55 + 56 + 57 + 61 + 63. */
  dueCents: Cents;
  /** YY: 59 + 62 + 64. */
  deductibleCents: Cents;
  /** XX minus YY: positive is payable (grid 71), negative is a credit (grid 72). */
  totalCents: Cents;
}

/**
 * Grid 81, 82 or 83 for a purchase on this account (BE2). Class 60 is goods for resale and materials,
 * class 2 is fixed assets; everything else is services and other goods.
 */
export function purchaseGrid(accountCode: string | null | undefined): '81' | '82' | '83' {
  if (accountCode?.startsWith('60')) return '81';
  if (accountCode?.startsWith('2')) return '83';
  return '82';
}

const zero = (n: number) => (n === 0 ? 0 : n);

/** What one journal line adds to the return. A purchase base counts in more than one grid. */
export function gridContributions(line: TaggedLine): Partial<Record<Grid, Cents>> {
  const r = line.vatRubric;
  if (!r || !line.vatComponent) return {};
  const debit = zero(line.amountCents);
  const credit = zero(-line.amountCents);
  const purchase = purchaseGrid(line.accountCode);
  switch (r) {
    case '00':
    case '01':
    case '02':
    case '03':
    case '44':
    case '45':
    case '46':
    case '47':
      return { [r]: credit };
    case '48':
    case '49':
      return { [r]: debit };
    case 'IN':
      return { [purchase]: debit };
    case 'INC':
      return { [purchase]: debit, '85': credit };
    case '86':
    case '87':
    case '88':
      return { [purchase]: debit, [r]: debit };
    case '86C':
      return { [purchase]: debit, '86': debit, '84': credit };
    case '88C':
      return { [purchase]: debit, '88': debit, '84': credit };
    case '87C':
      return { [purchase]: debit, '87': debit, '85': credit };
    case '54':
    case '55':
    case '56':
    case '57':
    case '61':
    case '63':
      return { [r]: credit };
    case '59':
    case '62':
    case '64':
      return { [r]: debit };
    default:
      return {}; // a rubric of the Dutch return
  }
}

/** Sums journal lines into the exact amounts of the VAT return. */
export function sumGrids(lines: readonly TaggedLine[]): GridTotals {
  const sums = new Map<string, bigint>();
  for (const l of lines) {
    for (const [grid, cents] of Object.entries(gridContributions(l))) sums.set(grid, (sums.get(grid) ?? 0n) + BigInt(cents));
  }
  const norm = (n: bigint) => (n === 0n ? 0 : Number(n));
  const grids = Object.fromEntries(GRIDS.map((g) => [g, norm(sums.get(g) ?? 0n)])) as Record<Grid, Cents>;
  const due = DUE_GRIDS.reduce((a, g) => a + BigInt(grids[g]), 0n);
  const deductible = DEDUCTIBLE_GRIDS.reduce((a, g) => a + BigInt(grids[g]), 0n);
  return { grids, dueCents: norm(due), deductibleCents: norm(deductible), totalCents: norm(due - deductible) };
}

/** Grids with a negative amount. The form has no minus sign, so such a return cannot be filed as it is (BE6). */
export function negativeGrids(totals: Pick<GridTotals, 'grids'>): Grid[] {
  return GRIDS.filter((g) => totals.grids[g] < 0);
}
