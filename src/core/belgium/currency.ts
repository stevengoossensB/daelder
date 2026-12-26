import { type Cents, MoneyError, divRoundHalfAwayFromZero } from '../money';
import { toEuroCents } from '../purchase';

/**
 * Bank accounts and loans in a foreign currency (docs/beslissingen-belgie.md BE39). Debit is positive, so a loan has a
 * negative position. What comes in counts at the rate of the day, what goes out at the average cost; the rest is a realised
 * difference. The valuation at the end of the year changes nothing in that cost.
 */

export interface Position {
  foreignCents: Cents;
  euroCents: Cents;
}

export const positionOf = (movements: readonly Position[]): Position => ({
  foreignCents: movements.reduce((n, m) => n + m.foreignCents, 0),
  euroCents: movements.reduce((n, m) => n + m.euroCents, 0),
});

/** The euro amount on the account and the realised difference; a loss is positive, as on account 654. */
export function currencyMovement(p: Position, foreignCents: Cents, valueCents: Cents): { euroCents: Cents; realisedCents: Cents } {
  const grows = p.foreignCents === 0 || Math.sign(p.foreignCents) === Math.sign(foreignCents);
  if (grows) return { euroCents: valueCents, realisedCents: 0 };
  if (Math.abs(foreignCents) > Math.abs(p.foreignCents)) throw new MoneyError('Dit is meer dan er op de rekening staat.');
  const euroCents = foreignCents === -p.foreignCents ? 0 - p.euroCents : Number(divRoundHalfAwayFromZero(BigInt(p.euroCents) * BigInt(foreignCents), BigInt(p.foreignCents)));
  return { euroCents, realisedCents: valueCents - euroCents };
}

export interface Valuation {
  adjustments: { key: string; closingCents: Cents; differenceCents: Cents }[];
  /** All accounts in this currency together; negative is a loss. */
  netCents: Cents;
}

/** The unrealised difference at the closing rate (foreign units per euro times 10^6), netted within one currency. */
export function valuationOf(positions: readonly (Position & { key: string })[], rateE6: number): Valuation {
  const adjustments = positions.map((p) => {
    const closingCents = toEuroCents(p.foreignCents, rateE6);
    return { key: p.key, closingCents, differenceCents: closingCents - p.euroCents };
  });
  return { adjustments, netCents: adjustments.reduce((n, a) => n + a.differenceCents, 0) };
}
