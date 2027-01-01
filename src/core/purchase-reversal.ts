import { quarterOf } from './reports';
import { correctionLimit, formatDateNl, quarterName } from './sales-invoice';

/** The texts about a purchase that replaces a reversed one (B242, B254). What the reversal itself does is in reversal.ts. */

interface Quarter {
  year: number;
  quarter: number;
}

const sameQuarter = (a: string, b: string) => quarterName(quarterOf(a)) === quarterName(quarterOf(b));

/**
 * For a draft that replaces a document whose reversal is a correction (B254). `belongs` is the quarter where the VAT of
 * the document belongs, `corrected` the one that the reversal corrects: a later one when the document was itself a
 * correction that went along in the return of that quarter.
 */
export function correctedReversalText(belongs: Quarter, corrected: Quarter): string {
  const same = quarterName(belongs) === quarterName(corrected);
  return (
    `Dit concept vervangt een stuk waarvan de tegenboeking een correctie is op de aangifte over ${quarterName(corrected)}. ` +
    (same
      ? 'Hoort de btw van dit concept ook in dat kwartaal, dan wordt het bij het boeken een correctie op dezelfde aangifte: samen zijn ze het verschil. '
      : `Daarin was de btw van dat stuk verwerkt. Hoort de btw van dit concept in ${quarterName(belongs)}, dan wordt het bij het boeken een correctie op die aangifte. `) +
    'Boek je het stuk niet opnieuw, dan is de hele btw van het oude stuk een correctie.'
  );
}

/**
 * For a draft that replaces a document that was a correction on `corrected`, undone by its reversal before it was in a
 * return (B254). `reopened`: the quarter was reopened since, so that it takes ordinary entries again (B255).
 */
export function undoneCorrectionText(corrected: Quarter, reopened: boolean): string {
  return (
    `Dit concept vervangt een stuk dat een correctie was op de aangifte over ${quarterName(corrected)}. De tegenboeking heeft die correctie opgeheven. ` +
    (reopened
      ? 'Dat kwartaal is heropend. Hoort de btw van dit concept erin, dan komt ze bij het boeken in de aangifte over dat kwartaal zelf.'
      : 'Hoort de btw van dit concept ook in dat kwartaal, dan wordt het bij het boeken weer een correctie op die aangifte.')
  );
}

/**
 * For a draft that replaces a document whose reversal is an ordinary entry in another quarter than the VAT was in, so
 * this draft belongs there too (B78). Null when both are in the same quarter. Dates are VAT dates.
 */
export function movedReversalText(vatDate: string, reversalVatDate: string): string | null {
  if (sameQuarter(vatDate, reversalVatDate)) return null;
  const from = quarterName(quarterOf(vatDate));
  return (
    `Dit concept vervangt een stuk waarvan de btw in ${from} staat. De tegenboeking haalt die btw uit de aangifte over ${quarterName(quarterOf(reversalVatDate))}. ` +
    'Geef dit concept daarom ook een factuurdatum in dat kwartaal, of in een later kwartaal als dat al is afgesloten; anders klopt de btw niet. ' +
    `Boek je het stuk niet opnieuw, dan is de hele btw van het oude stuk een correctie. ${correctionLimit(from)} ` +
    'Boek je het wel opnieuw en verschilt de btw meer dan EUR 1.000 van het oude stuk, dan moet dat verschil met een suppletie bij de Belastingdienst en mag het niet ook in de aangifte. ' +
    `Boek dit concept dan met de oude bedragen en de oude btw. Boek daarna het verschil met een memoriaalboeking met btw-codes, met het totaal op Crediteuren bij dit stuk, en kies daarbij ${from} als het kwartaal dat ze verbetert.`
  );
}

/**
 * Why a service cannot be booked on a delivery date that takes no VAT any more (B166), and what to do. Only for a
 * quarter without a return closed in the app; otherwise the document is a correction (B250). `replaced` are
 * the VAT dates of the document this draft replaces and of its reversal: that VAT is out of the return, so leaving it
 * out of this draft would lose it.
 */
export function closedServiceDateText(vatDate: string, closedReason: string, replaced: { vatDate: string; reversalVatDate: string } | null): string {
  const start = `De btw van deze dienst hoort bij de leverdatum ${formatDateNl(vatDate)}, en ${closedReason}.`;
  if (!replaced) {
    return `${start} Is die btw al aangegeven, kies dan de code zonder btw. Zo niet, en scheelt het hooguit EUR 1.000 aan btw, maak de leverdatum dan leeg: de btw gaat dan mee in de aangifte van de factuurdatum. Scheelt het meer, dan is een suppletie bij de Belastingdienst nodig. Die maak je buiten Daelder, want de aangifte over dat kwartaal is niet in Daelder afgesloten.`;
  }
  const noVat = 'Kies geen code zonder btw, want dan ontbreekt de btw in de aangifte.';
  if (sameQuarter(replaced.vatDate, replaced.reversalVatDate)) {
    return `${start} De tegenboeking van het vorige stuk heeft de btw uit de aangifte gehaald. Maak de leverdatum leeg: de btw gaat dan mee in de aangifte van de factuurdatum. ${correctionLimit(quarterName(quarterOf(vatDate)))} ${noVat}`;
  }
  return `${start} De tegenboeking van het vorige stuk heeft de btw uit ${quarterName(quarterOf(replaced.reversalVatDate))} gehaald. Maak de leverdatum leeg en geef dit concept een factuurdatum in dat kwartaal, of in een later kwartaal als dat al is afgesloten. ${noVat}`;
}
