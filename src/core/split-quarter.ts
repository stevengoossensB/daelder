import { type Cents, formatEuro } from './money';
import { type QuarterBooks, type Range, auditfiles, quarterState } from './quarter-state';
import { formatDateNl } from './sales-invoice';
import { quarterOf, shiftDate } from './vat-closing';

/**
 * A quarter that is not all in Daelder (B258): of one that is closed here the first part was imported or lies before the
 * start of the bookkeeping, so its return here is not the whole return. And of one that was filed with the previous
 * package, entries of its own can be in no return.
 */

export interface OutsideReturn {
  reason: 'imported' | 'before_start';
  /** The last day of the quarter that is not in its return: the last day of the quarter itself when none of it is. */
  through: string;
  message: string;
}

const TAKE_OVER = 'Neem ze over uit je vorige pakket en tel ze erbij op voordat je aangifte doet, ook bij een suppletie.';
/** Of imported days the VAT is in the ledger, and no closing here takes it off the VAT accounts. */
const ADD_UP =
  'Tel de exacte bedragen van de twee pakketten bij elkaar op en rond daarna pas af. De btw over de dagen uit de auditfile staat nog op Te betalen btw en Te vorderen btw. Boek dat saldo met een memoriaalboeking zonder btw-codes naar Btw-afdracht, anders klopt Btw-afdracht niet met wat je betaalt.';
const TAKE_OVER_IF_ANY = 'neem die dan over uit je vorige pakket en tel die erbij op voordat je aangifte doet, ook bij een suppletie.';

/**
 * The first part of a quarter that is not in its return, because Daelder does not have the VAT of those days. Only for a
 * quarter with a return here: of the others the previous package has the whole return.
 */
export function outsideReturn(range: Range, books: QuarterBooks): OutsideReturn | null {
  const state = quarterState(range, books);
  if (state === 'imported' || state === 'before_start') return null;
  const { start, end } = range;
  // The lock of a closed year lies over the quarters before the start too, and those have no return.
  if (books.start !== null && end < books.start) return null;
  const file = auditfiles(books).find((i) => start <= i.to && i.to < end);
  const beforeStart = books.vatStart !== null && books.vatStart > start ? [shiftDate(books.vatStart, -1), end].sort()[0]! : null;
  const begins = books.vatStart && formatDateNl(books.vatStart);
  if (file) {
    const later = beforeStart !== null && beforeStart > file.to;
    const through = later ? beforeStart : file.to;
    const which = `De cijfers tot en met ${formatDateNl(through)} zitten niet in deze aangifte`;
    const why = later ? `: de dagen tot en met ${formatDateNl(file.to)} komen uit de auditfile, en je boekhouding in Daelder begint pas op ${begins}` : ', want die dagen komen uit de auditfile';
    return { reason: 'imported', through, message: `${which}${why}. ${TAKE_OVER} ${ADD_UP}` };
  }
  if (beforeStart === null) return null;
  return {
    reason: 'before_start',
    through: beforeStart,
    message:
      beforeStart === end
        ? `Dit hele kwartaal ligt voor de dag waarop je boekhouding in Daelder begint, ${begins}, dus de cijfers ervan zitten niet in deze aangifte. Had je toen al btw aan te geven, ${TAKE_OVER_IF_ANY}`
        : `De cijfers tot en met ${formatDateNl(beforeStart)} zitten niet in deze aangifte, want je boekhouding in Daelder begint op ${begins}. Had je daarvoor al btw aan te geven, ${TAKE_OVER_IF_ANY}`,
  };
}

/** What to do about entries of its own with VAT in a quarter that was filed with the previous package. */
export function ownVatInImportedQuarterText({ count, netVatCents }: { count: number; netVatCents: Cents }): string {
  const one = count === 1;
  const which = `In dit kwartaal ${one ? 'staat 1 boeking' : `staan ${count} boekingen`} van jezelf met btw, per saldo `;
  const filed = 'Het kwartaal is met je vorige pakket aangegeven, dus deze';
  if (netVatCents === 0) {
    return `${which}geen btw. ${filed} ${one ? 'boeking zit' : 'boekingen zitten'} in geen aangifte van Daelder. Kijk na of die aangifte daardoor verandert, en verbeter haar dan zelf.`;
  }
  return `${which}${formatEuro(Math.abs(netVatCents))} ${netVatCents > 0 ? 'te betalen' : 'terug'}. ${filed} btw zit in geen aangifte van Daelder. Verbeter die aangifte zelf: tot en met EUR 1.000 tel je het bedrag bij je volgende aangifte op, daarboven doe je een suppletie. Boek het bedrag daarna met een memoriaalboeking zonder btw-codes naar Btw-afdracht.`;
}

/** Said before and after the import of an auditfile that stops inside a VAT quarter; null when it does not. */
export function splitQuarterWarning(endDate: string): string | null {
  const q = quarterOf(endDate);
  if (q.end === endDate) return null;
  return `De auditfile loopt tot en met ${formatDateNl(endDate)}, en dat is niet de laatste dag van een btw-kwartaal. De aangifte over kwartaal ${q.quarter} van ${q.year} stel je daarom samen uit twee pakketten: tot en met ${formatDateNl(endDate)} uit je vorige pakket, vanaf ${formatDateNl(shiftDate(endDate, 1))} uit Daelder.`;
}
