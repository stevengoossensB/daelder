import { formatDateNl } from '../sales-invoice';

/**
 * What a Belgian administration says about reversing a booking whose VAT period is closed, and about the draft that
 * replaces it (docs/beslissingen-belgie.md BE16, BE116). A correction goes into the return of an open period, whatever
 * its size: there is no supplement, and no limit of EUR 1.000.
 */

export function belgianReversalNotice(what: 'stuk' | 'boeking', closedReason: string): string {
  const [the, it] = what === 'stuk' ? ['dit stuk', 'het'] : ['deze boeking', 'ze'];
  return `De btw van ${the} blijft in de aangifte waarin ${it} staat, want ${closedReason}. De tegenboeking haalt de btw uit de aangifte van de periode waarin je tegenboekt.`;
}

export const BELGIAN_REPLACED_TEXT =
  'Dit concept vervangt een stuk uit een btw-periode die al is afgesloten. De tegenboeking haalt de btw van dat stuk uit de aangifte van de periode van de tegenboeking. ' +
  'Boek ook dit concept in een open periode, anders klopt de aftrek niet.';

export const belgianClosedServiceDateText = (vatDate: string, closedReason: string): string =>
  `De btw van deze dienst hoort bij de leverdatum ${formatDateNl(vatDate)}, en ${closedReason}. Is die btw al aangegeven, kies dan de code zonder btw. Zo niet, maak de leverdatum dan leeg: de btw gaat dan mee in de aangifte van de factuurdatum.`;
