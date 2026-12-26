import { type VatCodeDef } from '../vat';

/** The VAT on cars in Belgium (docs/beslissingen-belgie.md BE4, BE27): which accounts and codes the choice of the owner is about. */

/** Rollend materieel and Autokosten: buying a car and what it costs to use. */
export const CAR_ACCOUNT_CODES = ['241000', '614100'] as const;

/** A code that deducts only a part of 21%: 50%, the flat rate of 35%, or the share someone worked out (methods 1 and 2). */
export function isCarVatCode(def: Pick<VatCodeDef, 'direction' | 'mechanism' | 'rateBps' | 'deductibleBps'>): boolean {
  const deductible = def.deductibleBps ?? 10000;
  return def.direction === 'purchase' && def.mechanism === 'charged' && def.rateBps === 2100 && deductible > 0 && deductible < 10000;
}
