import { type JournalLineDraft, assertValidJournalLines } from '../journal';
import { type Cents } from '../money';

/**
 * Costs and income of which a part belongs to the year before or after the booking (docs/beslissingen-belgie.md
 * BE31). Two entries: one on 31 December that moves the part to an accrual account, and its mirror image on 1 January.
 * VAT stays where it is. Pure functions; the service prepares memoriaal drafts.
 */

/** The part belongs to the year after the booking (paid in advance), or to the year before it (still to come then). */
export const ACCRUAL_DIRECTIONS = ['next', 'previous'] as const;
export type AccrualDirection = (typeof ACCRUAL_DIRECTIONS)[number];

export class AccrualError extends Error {
  constructor(public readonly code: 'invalid_amount' | 'nothing_booked' | 'too_much') {
    super(code);
  }
}

/** The accrual account of the minimum chart (490 to 493) for each case. */
export function accrualAccountCode(type: 'expense' | 'revenue', direction: AccrualDirection): '490000' | '491000' | '492000' | '493000' {
  if (direction === 'next') return type === 'expense' ? '490000' : '493000';
  return type === 'expense' ? '492000' : '491000';
}

/** The year whose 31 December gets the first entry. */
export const accrualYear = (bookedOn: string, direction: AccrualDirection): number => Number(bookedOn.slice(0, 4)) - (direction === 'previous' ? 1 : 0);

export interface AccrualInput {
  direction: AccrualDirection;
  bookedOn: string;
  /** What the booking put on the cost or income account: debit is positive. Deductible VAT is not in it. */
  bookedCents: Cents;
  /** Already moved to another year by earlier accruals of this booking, always positive. */
  movedCents: Cents;
  /** The part that belongs to the other year, always positive. */
  amountCents: Cents;
  accountId: string;
  accrualAccountId: string;
}

export function buildAccrual(input: AccrualInput): { year: number; first: { date: string; lines: JournalLineDraft[] }; second: { date: string; lines: JournalLineDraft[] } } {
  const { bookedCents, movedCents, amountCents } = input;
  if (![bookedCents, movedCents, amountCents].every(Number.isSafeInteger) || amountCents <= 0) throw new AccrualError('invalid_amount');
  if (bookedCents === 0) throw new AccrualError('nothing_booked');
  if (amountCents > Math.abs(bookedCents) - movedCents) throw new AccrualError('too_much');
  const year = accrualYear(input.bookedOn, input.direction);
  // Out of the year of the booking, or into the year before it.
  const signed = Math.sign(bookedCents) * amountCents * (input.direction === 'next' ? -1 : 1);
  const lines = (n: Cents): JournalLineDraft[] => [
    { accountId: input.accountId, amountCents: n },
    { accountId: input.accrualAccountId, amountCents: -n },
  ];
  const first = lines(signed);
  const second = lines(-signed);
  assertValidJournalLines(first);
  assertValidJournalLines(second);
  return { year, first: { date: `${year}-12-31`, lines: first }, second: { date: `${year + 1}-01-01`, lines: second } };
}

/** The part of an amount that lies after `yearEnd`, by the days of the period the invoice is about. */
export function partAfter(amountCents: Cents, from: string, to: string, yearEnd: string): Cents {
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const total = day(to) - day(from) + 1;
  if (!Number.isInteger(total) || total < 1) throw new AccrualError('invalid_amount');
  const after = Math.min(total, Math.max(0, day(to) - day(yearEnd)));
  const abs = BigInt(Math.abs(amountCents));
  const part = Number((2n * abs * BigInt(after) + BigInt(total)) / (2n * BigInt(total)));
  return amountCents < 0 && part !== 0 ? -part : part;
}
