import { type Cents, assertCents } from '../money';

/**
 * VAT corrections in grid 61 and 62 of the Belgian return (docs/beslissingen-belgie.md BE28): an amount of VAT that
 * follows from no invoice, such as a mistake in an earlier return, the yearly revision or a decision of the tax
 * administration. A credit note has its own grids (BE3).
 */

/** 61: in favour of the State. 62: in favour of the business. */
export const CORRECTION_GRIDS = ['61', '62'] as const;
export type CorrectionGrid = (typeof CORRECTION_GRIDS)[number];

export const isCorrectionGrid = (tag: string | null | undefined): tag is CorrectionGrid => tag === '61' || tag === '62';

export class VatCorrectionError extends Error {}

/**
 * The two lines of a correction. VAT the business owes is a credit on Verschuldigde btw, VAT it gets back a debit on
 * Terugvorderbare btw; the other side is the account where the difference belongs, usually a cost.
 */
export function buildVatCorrection(input: { grid: CorrectionGrid; amountCents: Cents; accounts: { vatPayable: string; vatReceivable: string }; counterAccountId: string }): { accountId: string; amountCents: Cents; vatGrid: CorrectionGrid | null }[] {
  assertCents(input.amountCents);
  if (input.amountCents <= 0) throw new VatCorrectionError('A correction has a positive amount; the grid says in whose favour it is');
  const owed = input.grid === '61';
  return [
    { accountId: owed ? input.accounts.vatPayable : input.accounts.vatReceivable, amountCents: owed ? -input.amountCents : input.amountCents, vatGrid: input.grid },
    { accountId: input.counterAccountId, amountCents: owed ? input.amountCents : -input.amountCents, vatGrid: null },
  ];
}
