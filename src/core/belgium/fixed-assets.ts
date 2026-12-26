import { type JournalLineDraft, assertValidJournalLines, mergeLines } from '../journal';
import { type Cents } from '../money';

/**
 * The register of fixed assets and their straight-line depreciation (docs/beslissingen-belgie.md BE30). One function
 * says what is depreciated at the end of a year; the charge of a year, the schedule and the book value follow from
 * it, so a schedule always ends on exactly the depreciable amount. Pure functions; the service prepares memoriaal
 * drafts with these amounts.
 */

export type AssetErrorCode =
  | 'invalid_amount'
  | 'residual_too_high'
  | 'life_or_rate'
  | 'invalid_life'
  | 'invalid_rate'
  | 'invalid_date'
  | 'opening_incomplete'
  | 'opening_too_high'
  | 'opening_before_use'
  | 'depreciated_too_much';

export class AssetError extends Error {
  constructor(public readonly code: AssetErrorCode) {
    super(code);
  }
}

/** In the first year: by the days from the date in use, or a whole year (only a sole proprietorship). */
export const FIRST_YEAR_RULES = ['pro_rata', 'full'] as const;
export type FirstYearRule = (typeof FIRST_YEAR_RULES)[number];

export interface AssetPlan {
  /** What the asset cost, with the VAT that is not deductible. */
  costCents: Cents;
  /** What it is expected to be worth at the end: not depreciated. */
  residualCents: Cents;
  inUseOn: string;
  /** Exactly one of the two: the useful life in months, or the yearly rate in basis points. */
  lifeMonths: number | null;
  rateBps: number | null;
  firstYear: FirstYearRule;
  /** Already depreciated up to and including `openingYear`, in earlier books. */
  openingDepreciatedCents: Cents;
  openingYear: number | null;
}

export interface ScheduleYear {
  year: number;
  chargeCents: Cents;
  /** Depreciated in total at the end of the year. */
  accumulatedCents: Cents;
  bookValueCents: Cents;
}

const MAX_YEARS = 100;
const yearOf = (date: string) => Number(date.slice(0, 4));

/** Days from the date to the end of its year, that day included. */
function daysLeft(date: string): { days: bigint; ofYear: bigint } {
  const y = yearOf(date);
  const day = 86_400_000;
  const start = Date.UTC(y, 0, 1);
  const next = Date.UTC(y + 1, 0, 1);
  return { days: BigInt((next - Date.parse(`${date}T00:00:00Z`)) / day), ofYear: BigInt((next - start) / day) };
}

export function assertAssetPlan(p: AssetPlan): void {
  for (const n of [p.costCents, p.residualCents, p.openingDepreciatedCents]) if (!Number.isSafeInteger(n) || n < 0) throw new AssetError('invalid_amount');
  if (p.costCents === 0) throw new AssetError('invalid_amount');
  if (p.residualCents >= p.costCents) throw new AssetError('residual_too_high');
  if ((p.lifeMonths === null) === (p.rateBps === null)) throw new AssetError('life_or_rate');
  if (p.lifeMonths !== null && (!Number.isInteger(p.lifeMonths) || p.lifeMonths < 12 || p.lifeMonths > MAX_YEARS * 12)) throw new AssetError('invalid_life');
  if (p.rateBps !== null && (!Number.isInteger(p.rateBps) || p.rateBps < 10_000 / MAX_YEARS || p.rateBps > 10_000)) throw new AssetError('invalid_rate');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.inUseOn) || new Date(`${p.inUseOn}T00:00:00Z`).toISOString().slice(0, 10) !== p.inUseOn) throw new AssetError('invalid_date');
  if (p.openingYear === null ? p.openingDepreciatedCents !== 0 : false) throw new AssetError('opening_incomplete');
  if (p.openingYear !== null && p.openingYear < yearOf(p.inUseOn)) throw new AssetError('opening_before_use');
  if (p.openingDepreciatedCents > p.costCents - p.residualCents) throw new AssetError('opening_too_high');
}

/** Depreciated at the end of `year`. Everything else in this file follows from this. */
export function accumulatedAt(p: AssetPlan, year: number): Cents {
  assertAssetPlan(p);
  const base = BigInt(p.costCents - p.residualCents);
  // The yearly part of the depreciable amount: 12/months, or the rate.
  const [num, den] = p.lifeMonths !== null ? [12n, BigInt(p.lifeMonths)] : [BigInt(p.rateBps!), 10_000n];
  let start = 0n;
  // Years depreciated, as a fraction.
  let years: bigint;
  let part = 1n;
  if (p.openingYear !== null) {
    start = BigInt(p.openingDepreciatedCents);
    if (year < p.openingYear) return 0;
    years = BigInt(year - p.openingYear);
  } else {
    const first = yearOf(p.inUseOn);
    if (year < first) return 0;
    const { days, ofYear } = p.firstYear === 'full' ? { days: 1n, ofYear: 1n } : daysLeft(p.inUseOn);
    part = ofYear;
    years = days + BigInt(year - first) * ofYear;
  }
  const d = den * part;
  const total = start + (2n * base * num * years + d) / (2n * d);
  return Number(total > base ? base : total);
}

/** The depreciation of one year. Of the opening year and before it there is none: that is in the earlier books. */
export function chargeOf(p: AssetPlan, year: number): Cents {
  if (p.openingYear !== null && year <= p.openingYear) return 0;
  return accumulatedAt(p, year) - accumulatedAt(p, year - 1);
}

/** Every year with depreciation, until the depreciable amount is reached. */
export function depreciationSchedule(p: AssetPlan): ScheduleYear[] {
  const base = p.costCents - p.residualCents;
  const out: ScheduleYear[] = [];
  let year = p.openingYear !== null ? p.openingYear + 1 : yearOf(p.inUseOn);
  if (accumulatedAt(p, year - 1) === base) return [];
  for (;;) {
    const accumulatedCents = accumulatedAt(p, year);
    out.push({ year, chargeCents: chargeOf(p, year), accumulatedCents, bookValueCents: p.costCents - accumulatedCents });
    if (accumulatedCents === base) return out;
    year++;
  }
}

/** The account the depreciation of an asset account is booked on in the standard chart: 240100 has 240109. */
export function depreciationCodeFor(assetCode: string): string {
  return `${assetCode.slice(0, -1)}9`;
}

/** An account for the cost of an asset with depreciation: classes 20 to 27, without the depreciation accounts. */
export function isAssetAccountCode(code: string): boolean {
  return /^2[0-7]\d+$/.test(code) && !code.endsWith('9');
}

/** The yearly entry: one line per account, for all assets together. */
export function buildDepreciationEntry(charges: readonly { amountCents: Cents; expenseAccountId: string; depreciationAccountId: string }[]): JournalLineDraft[] {
  const lines = mergeLines(charges.filter((c) => c.amountCents !== 0).flatMap((c) => [
    { accountId: c.expenseAccountId, amountCents: c.amountCents },
    { accountId: c.depreciationAccountId, amountCents: -c.amountCents },
  ]));
  assertValidJournalLines(lines);
  return lines;
}

export interface DisposalInput {
  costCents: Cents;
  /** Booked depreciation up to the disposal. */
  accumulatedCents: Cents;
  /** What the sale brought in, without VAT; 0 when the asset is scrapped. */
  proceedsCents: Cents;
  accounts: { asset: string; depreciation: string; proceeds: string; gain: string; loss: string };
}

/**
 * Takes a sold or scrapped asset off the books. The sale itself is booked by its invoice, on the account for the
 * proceeds; this entry moves that amount away, so that only the gain or the loss is left.
 */
export function buildDisposalEntry(input: DisposalInput): { gainCents: Cents; lines: JournalLineDraft[] } {
  const { accounts: a } = input;
  for (const n of [input.costCents, input.accumulatedCents, input.proceedsCents]) if (!Number.isSafeInteger(n) || n < 0) throw new AssetError('invalid_amount');
  if (input.accumulatedCents > input.costCents) throw new AssetError('depreciated_too_much');
  const gainCents = input.proceedsCents - (input.costCents - input.accumulatedCents);
  const lines = mergeLines(
    [
      { accountId: a.asset, amountCents: -input.costCents },
      { accountId: a.depreciation, amountCents: input.accumulatedCents },
      { accountId: a.proceeds, amountCents: input.proceedsCents },
      { accountId: gainCents > 0 ? a.gain : a.loss, amountCents: -gainCents },
    ].filter((l) => l.amountCents !== 0),
  );
  assertValidJournalLines(lines);
  return { gainCents, lines };
}
