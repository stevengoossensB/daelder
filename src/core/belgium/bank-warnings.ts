import { type BankBookingWarning } from '../bank-booking';
import { type Cents } from '../money';

/**
 * A payment difference in a Belgian administration (docs/beslissingen-belgie.md BE47). Daelder books it without VAT, as in
 * the Netherlands. The Dutch texts name terms and exceptions of Dutch law, so these say less: what to look at, and that a
 * credit note changes the VAT.
 */
export function belgianDifferenceWarnings(input: { differenceCents: Cents; purchase: boolean }): BankBookingWarning[] {
  const { differenceCents, purchase } = input;
  // The VAT in it is less than half a cent, also at 21%.
  if (Math.abs(differenceCents) <= 2) return [];
  if (!purchase && differenceCents < 0) {
    return [{ code: 'sales_underpaid', message: 'Het verschil is zonder btw afgeboekt. Moet de btw over het niet betaalde deel omlaag, maak dan een creditnota.' }];
  }
  if (purchase && differenceCents > 0) {
    return [{ code: 'purchase_underpaid', message: 'Er is minder betaald dan op het inkoopstuk staat. Wordt het restant nooit betaald, dan moet je de afgetrokken btw daarover mogelijk terugstorten; vraag een creditnota aan de leverancier.' }];
  }
  return [];
}
