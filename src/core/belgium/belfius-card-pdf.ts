import { BankFileError, type ParsedStatement, type ParsedTransaction, cleanText } from '../bank-statement';
import { belgianAmountToCents, belgianDate } from './bank-shared';

/**
 * The monthly spending statement (uitgavenstaat) of a Belfius Mastercard or Visa, from the text of the
 * PDF. The card is an account of its own (BE21): the current account only shows the monthly total, so
 * putting the purchases there would count them twice. The statement says when that total is collected;
 * it becomes a last transaction that brings the card back to zero.
 */

const TRANSACTION = /^(\d\d\/\d\d) (\d\d\/\d\d) (.+?) (\d[\d.]*,\d\d) ?EUR ?([+-])$/;

export function isBelfiusCardStatement(text: string): boolean {
  return text.includes('UITGAVENSTAAT') && /Transacties ?- ?Kaartnummer/.test(text) && text.includes('Belfius');
}

export function parseBelfiusCardStatement(source: string): ParsedStatement {
  const lines = source.split('\n').map((l) => cleanText(l) ?? '');
  const text = lines.join('\n');
  const required = (pattern: RegExp, what: string) => {
    const m = pattern.exec(text);
    if (!m) throw new BankFileError(`De uitgavenstaat van Belfius is niet leesbaar: ${what} ontbreekt.`);
    return m;
  };
  const closing = belgianDate(required(/Afsluitingsdatum:? (\d\d\/\d\d\/\d{4})/, 'de afsluitingsdatum')[1]!, 'afsluitingsdatum');
  const collected = belgianDate(required(/Datum van debet:? (\d\d\/\d\d\/\d{4})/, 'de datum van debet')[1]!, 'datum van debet');
  const reference = required(/Klantenreferentie:? (\d{4,20})/, 'de klantenreferentie')[1]!;
  const card = required(/Transacties ?- ?Kaartnummer ([\dX* ]+\d)/i, 'het kaartnummer')[1]!;
  const total = required(/Totaal ([\d.]+,\d\d) ?EUR ?([+-])/, 'het totaal');
  const totalCents = belgianAmountToCents(`${total[2] === '-' ? '-' : ''}${total[1]}`, 'totaal');

  /** Day and month belong to the year up to the closing date. */
  const dateOf = (dayMonth: string) => {
    const [d, m] = dayMonth.split('/') as [string, string];
    const year = Number(closing.slice(0, 4)) - (m > closing.slice(5, 7) ? 1 : 0);
    return belgianDate(`${d}/${m}/${year}`, 'datum van een kaartbetaling');
  };
  const transactions = lines.flatMap((line): ParsedTransaction[] => {
    const m = TRANSACTION.exec(line);
    if (!m) return [];
    return [{
      bookingDate: dateOf(m[1]!),
      valueDate: dateOf(m[2]!),
      amountCents: belgianAmountToCents(`${m[5] === '-' ? '-' : ''}${m[4]}`, 'bedrag van een kaartbetaling'),
      counterpartyName: m[3]!,
      counterpartyIban: null,
      description: m[3]!,
      paymentReference: null,
      endToEndId: null,
      mandateId: null,
      bankReference: null,
      transactionCode: null,
      balanceAfterCents: null,
      raw: { regel: line },
    }];
  });
  if (transactions.length === 0) throw new BankFileError('In de uitgavenstaat van Belfius zijn geen transacties gevonden.');

  const sum = (list: readonly ParsedTransaction[]) => list.reduce((a, t) => a + t.amountCents, 0);
  const net = sum(transactions) === totalCents;
  // Without this check a line that was not recognised would disappear silently.
  if (!net && sum(transactions.filter((t) => t.amountCents < 0)) !== totalCents) {
    throw new BankFileError('De gelezen transacties tellen niet op tot het totaal van de uitgavenstaat. Er is niets geïmporteerd.');
  }
  const notices = [
    net
      ? { code: 'card_account', message: 'De kaart staat als aparte rekening in Daelder. Boek de maandelijkse afrekening hier en de afschrijving op je zichtrekening allebei als overboeking tussen eigen rekeningen.' }
      : { code: 'card_no_settlement', message: 'Op deze uitgavenstaat staan terugbetalingen die niet in het totaal zitten. Daarom is de maandelijkse afrekening niet toegevoegd: kijk het bedrag na op je zichtrekening.' },
  ];
  if (net && totalCents !== 0) {
    transactions.push({
      bookingDate: collected,
      valueDate: collected,
      amountCents: -totalCents,
      counterpartyName: 'Belfius',
      counterpartyIban: null,
      description: `Afrekening kredietkaart, uitgavenstaat van ${closing.slice(8)}/${closing.slice(5, 7)}/${closing.slice(0, 4)}`,
      paymentReference: null,
      endToEndId: null,
      mandateId: null,
      bankReference: null,
      transactionCode: null,
      balanceAfterCents: null,
      raw: { totaal: total[0], 'datum van debet': collected },
    });
  }
  transactions.sort((a, b) => (a.bookingDate < b.bookingDate ? -1 : a.bookingDate > b.bookingDate ? 1 : 0));
  return {
    format: 'belfius_card_pdf',
    accountIban: `BELFIUSKAART${reference}`,
    accountName: `Kredietkaart Belfius ${card.replace(/\s/g, '').slice(-4)}`,
    currency: 'EUR',
    periodStart: transactions[0]!.bookingDate,
    periodEnd: transactions.at(-1)!.bookingDate,
    openingBalanceCents: null,
    closingBalanceCents: null,
    transactions,
    notices,
  };
}
