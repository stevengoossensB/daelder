import { quarterOf } from './reports';
import { correctionLimit, quarterName } from './sales-invoice';
import { correctionVatDate } from './vat-correction';

/**
 * Reversing a booked purchase or a memoriaal entry (B242). The reversal takes the VAT out of the quarter it is in, so
 * that booking it again with its own date leaves every return as it should be. When the return of that quarter is
 * closed in the app, the reversal is a correction on it (B254). When the quarter takes no VAT for another reason, the VAT
 * goes out of the quarter of the reversal (B21).
 */

/** What the reversal of an entry corrects. */
export interface ReversalCorrection {
  quarter: { year: number; quarter: number };
  /** The entry is itself a correction, and in no return or supplement yet. */
  open: boolean;
  firstQuarterWithoutReturn: { start: string; end: string };
}

export interface ReversibleEntry {
  date: string;
  vatDate: string;
  /**
   * `return`: it has VAT for a return. `accounts`: only lines without a rubric on the VAT accounts, as in a VAT
   * transfer; no return changes, but a closed VAT quarter does not take them either (B38). `none`: no VAT at all.
   */
  vat: 'return' | 'accounts' | 'none';
  /** Set when the reversal is a correction on a closed quarter (B254). */
  corrects?: ReversalCorrection | null;
}

export interface EntryReversal {
  /** The proposed date: that of the booking while its period takes the reversal, otherwise today. */
  date: string;
  /**
   * The VAT date of the booking, or for a correction one in the first quarter without a return. Null when the VAT date of
   * the booking takes no VAT any more, or without VAT for a return: then the date of the reversal counts.
   */
  vatDate: string | null;
  /** The closed quarter that the reversal corrects; the user has to confirm that. */
  correctsQuarter: { year: number; quarter: number } | null;
  /** What the user has to know before the reversal: the VAT is corrected on a closed quarter, or in another one. */
  notice: string | null;
}

export interface ClosedDates {
  entriesOn: (date: string) => boolean;
  /** Why a date takes no VAT entries any more, or null when it still does. */
  vatOn: (date: string) => string | null;
}

export function entryReversal(booked: ReversibleEntry, closed: ClosedDates, today: string, what: 'stuk' | 'boeking'): EntryReversal {
  const reason = booked.vat === 'return' ? closed.vatOn(booked.vatDate) : null;
  const vatDate = booked.vat === 'return' && reason === null ? booked.vatDate : null;
  // Without a VAT date of its own the reversal has its VAT on its own date, which then has to be open for that too.
  const sameDate = !closed.entriesOn(booked.date) && (booked.vat === 'none' || vatDate !== null || closed.vatOn(booked.date) === null);
  const date = sameDate || today < booked.date ? booked.date : today;
  const { corrects } = booked;
  if (corrects) {
    return { date, vatDate: correctionVatDate(date, corrects.firstQuarterWithoutReturn), correctsQuarter: corrects.quarter, notice: correctionNotice(corrects, what) };
  }
  const quarter = quarterName(quarterOf(booked.vatDate));
  return {
    date,
    vatDate,
    correctsQuarter: null,
    notice: reason && `De btw van ${what === 'stuk' ? 'dit stuk' : 'deze boeking'} hoort bij ${quarter}, maar ${reason}. De tegenboeking haalt de btw daarom uit het kwartaal waarin je tegenboekt. ${correctionLimit(quarter)}`,
  };
}

function correctionNotice({ quarter, open }: ReversalCorrection, what: 'stuk' | 'boeking'): string {
  const over = `aangifte over ${quarterName(quarter)}`;
  if (open) {
    return `${what === 'stuk' ? 'Dit stuk' : 'Deze boeking'} is een correctie op de ${over}, en staat nog in geen aangifte of suppletie. De tegenboeking wordt ook een correctie op die aangifte. Samen heffen ze elkaar op.`;
  }
  return (
    `De btw van ${what === 'stuk' ? 'dit stuk' : 'deze boeking'} zit in de afgesloten ${over}. De tegenboeking wordt een correctie op die aangifte. ` +
    'Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.'
  );
}
