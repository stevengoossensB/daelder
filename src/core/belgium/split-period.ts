import { type QuarterBooks, type Range } from '../quarter-state';
import { formatDateNl } from '../sales-invoice';
import { type OutsideReturn, outsideReturn } from '../split-quarter';
import { type VatPeriodKind, shiftDate, vatPeriodLabel, vatPeriodOf } from './periods';

/**
 * A Belgian VAT period that is not all in Daelder (BE122): the same rule as for a Dutch quarter (B258, ../split-quarter), for a
 * month or a quarter, in Belgian words and without the rounding to whole euros.
 */

const TAKE_OVER = 'Neem ze over uit je vorige programma en tel ze erbij op voordat je aangifte doet. Het bestand voor Intervat bevat alleen het deel uit Daelder: pas de bedragen dus aan in Intervat.';

export function belgianOutsideReturn(range: Range, books: QuarterBooks): OutsideReturn | null {
  const o = outsideReturn(range, books);
  if (!o) return null;
  const which = `De cijfers tot en met ${formatDateNl(o.through)} zitten niet in deze aangifte`;
  if (o.reason === 'imported') {
    return { ...o, message: `${which}, want die dagen zijn geïmporteerd. ${TAKE_OVER} De btw over de geïmporteerde dagen staat nog op Verschuldigde btw en Terugvorderbare btw. Boek dat saldo met een memoriaalboeking zonder btw-codes naar Btw-rekening, anders klopt Btw-rekening niet met wat je betaalt.` };
  }
  return { ...o, message: `${which}, want ze vallen voor de start van je boekhouding in Daelder. Had je toen al btw aan te geven? ${TAKE_OVER}` };
}

/** Said before and after an import that stops inside a VAT period; null when it does not. */
export function splitPeriodWarning(endDate: string, kind: VatPeriodKind): string | null {
  const p = vatPeriodOf(endDate, kind);
  if (p.end === endDate) return null;
  return `De import loopt tot en met ${formatDateNl(endDate)}, en dat is niet de laatste dag van een btw-periode. De aangifte over ${vatPeriodLabel(p)} stel je daarom samen uit twee programma's: tot en met ${formatDateNl(endDate)} uit je vorige programma, vanaf ${formatDateNl(shiftDate(endDate, 1))} uit Daelder.`;
}
