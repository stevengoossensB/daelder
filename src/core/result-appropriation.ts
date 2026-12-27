import { type JournalLineDraft, assertValidJournalLines, mergeLines } from './journal';
import { type Cents } from './money';

/**
 * Appropriating the result of a bv (PLAN.md fase 11, B86, B117): after the decision of the shareholders the
 * result goes from "Onverdeeld resultaat" to reserves and dividend. Pure functions; the service prepares a
 * memoriaal draft with these lines.
 */

export type ResultAppropriationErrorCode = 'nothing_to_appropriate' | 'invalid_amount' | 'invalid_reserve';

export class ResultAppropriationError extends Error {
  constructor(public readonly code: ResultAppropriationErrorCode) {
    super(code);
  }
}

/**
 * Share capital and share premium: what the shareholders paid in. Profit does not go there by a decision about the
 * result alone (B152), so the appropriation offers neither. By code in the chart of a bv, or by name for an own account.
 */
export const isPaidInCapital = (a: { code: string; name: string }): boolean =>
  a.code === '0600' || a.code === '0610' || /^agio|^kapitaal$|aandelenkapitaal|\b(geplaatst|gestort|opgevraagd)\b.*kapitaal/i.test(a.name.trim());

/** Dividend tax in percent (WDB art. 5, B86). */
export const DIVIDEND_TAX_PERCENT = 15;

/** The dividend tax on a gross dividend, down to whole euros: the return has no cents (B165). */
export function dividendTax(grossCents: Cents): Cents {
  return Number((BigInt(grossCents) * BigInt(DIVIDEND_TAX_PERCENT)) / 10_000n) * 100;
}

export interface AppropriationInput {
  /** What is on the account for the result: positive is profit, negative is loss. */
  resultCents: Cents;
  /** Gross dividend on which dividend tax is withheld. */
  dividendWithTaxCents: Cents;
  /** Dividend without withholding, for a parent company (B86). */
  dividendWithoutTaxCents: Cents;
  /** Amounts for specific reserves; what is left goes to (or comes from) the other reserves. */
  reserves: readonly { accountId: string; amountCents: Cents }[];
  accounts: { unappropriated: string; otherReserves: string; dividendPayable: string; dividendTaxPayable: string };
}

export interface ResultAppropriation {
  dividendTaxCents: Cents;
  /** What the shareholders receive: the dividend minus the tax withheld. */
  dividendPayableCents: Cents;
  /** Added to the other reserves; negative is taken from them. */
  otherReservesCents: Cents;
  lines: JournalLineDraft[];
}

export function buildResultAppropriation(input: AppropriationInput): ResultAppropriation {
  const { accounts: a } = input;
  const whole = (n: Cents, min: number) => {
    if (!Number.isSafeInteger(n) || n < min) throw new ResultAppropriationError('invalid_amount');
    return BigInt(n);
  };
  const result = whole(input.resultCents, Number.MIN_SAFE_INTEGER);
  const withTax = whole(input.dividendWithTaxCents, 0);
  const withoutTax = whole(input.dividendWithoutTaxCents, 0);
  let reserved = 0n;
  for (const r of input.reserves) {
    if (r.accountId === a.unappropriated) throw new ResultAppropriationError('invalid_reserve');
    reserved += whole(r.amountCents, 1);
  }
  const dividend = withTax + withoutTax;
  if (result === 0n && dividend === 0n && reserved === 0n) throw new ResultAppropriationError('nothing_to_appropriate');
  const tax = dividendTax(input.dividendWithTaxCents);
  const cents = (n: bigint) => (n === 0n ? 0 : Number(n));
  const dividendPayableCents = cents(dividend - BigInt(tax));
  const otherReservesCents = cents(result - dividend - reserved);
  const lines = mergeLines(
    [
      { accountId: a.unappropriated, amountCents: cents(result), description: 'Resultaat bestemd' },
      { accountId: a.dividendPayable, amountCents: cents(-BigInt(dividendPayableCents)), description: 'Dividend' },
      { accountId: a.dividendTaxPayable, amountCents: cents(-BigInt(tax)), description: 'Dividendbelasting' },
      ...input.reserves.map((r) => ({ accountId: r.accountId, amountCents: -r.amountCents, description: 'Naar reserve' })),
      { accountId: a.otherReserves, amountCents: cents(-BigInt(otherReservesCents)), description: otherReservesCents < 0 ? 'Ten laste van reserve' : 'Naar reserve' },
    ].filter((l) => l.amountCents !== 0),
  );
  assertValidJournalLines(lines);
  return { dividendTaxCents: tax, dividendPayableCents, otherReservesCents, lines };
}
