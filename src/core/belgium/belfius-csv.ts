import { BankFileError, type ParsedStatement, type ParsedTransaction, cleanText, normalizeIban } from '../bank-statement';
import { BELGIAN_EXPORT_IBAN, assertEuro, belgianAmountToCents, belgianDate, joinTexts, paymentReferenceIn, readSemicolonCsv } from './bank-shared';

/**
 * The CSV export of Belfius: first the search criteria and the latest balance, then a table with one
 * row per transaction. The latest balance is that of the moment of the export. It is only the closing
 * balance of the file when the search left out nothing up to that moment; otherwise the balances are unknown.
 */

const HEADER = ['Rekening', 'Boekingsdatum', 'Rekeninguittrekselnummer', 'Transactienummer', 'Rekening tegenpartij', 'Naam tegenpartij bevat', 'Straat en nummer', 'Postcode en gemeente', 'Transactie', 'Valutadatum', 'Bedrag', 'Devies', 'BIC', 'Landcode', 'Mededelingen'];
const FROM = /^boekingsdatum (vanaf|van)$/i;
const TO = /^boekingsdatum tot( en met)?$/i;
const BALANCE = /^laatste saldo$/i;
const BALANCE_DATE = /^datum\/uur van het laatste saldo$/i;

const isHeader = (fields: readonly string[]) => HEADER.every((h, i) => fields[i]?.trim() === h);

export function isBelfiusCsv(text: string): boolean {
  return text.slice(0, 20_000).split(/[\r\n]+/).some((l) => isHeader(l.split(';').map((f) => f.trim().replace(/^"|"$/g, ''))));
}

export function parseBelfiusCsv(text: string): ParsedStatement[] {
  const rows = readSemicolonCsv(text);
  const at = rows.findIndex((r) => isHeader(r.fields));
  if (at < 0) throw new BankFileError('Onbekend CSV-formaat: de kolomkoppen van Belfius ontbreken.');

  let balance: string | null = null;
  let balanceDate: string | null = null;
  let until: string | null = null;
  let filtered = false;
  for (const { fields } of rows.slice(0, at)) {
    const label = fields[0]!.trim();
    const value = (fields[1] ?? '').trim();
    if (!value) continue;
    if (BALANCE.test(label)) balance = value;
    else if (BALANCE_DATE.test(label)) balanceDate = belgianDate(value.split(/\s+/)[0]!, 'datum van het laatste saldo');
    else if (TO.test(label)) until = belgianDate(value, 'einddatum van de export');
    else if (!FROM.test(label)) filtered = true;
  }

  const accounts = new Map<string, ParsedTransaction[]>();
  for (const { line, fields } of rows.slice(at + 1)) {
    const get = (name: string) => fields[HEADER.indexOf(name)] ?? '';
    const iban = normalizeIban(get('Rekening'));
    if (!iban || !BELGIAN_EXPORT_IBAN.test(iban)) throw new BankFileError(`Ongeldig rekeningnummer in regel ${line}.`);
    assertEuro(get('Devies').trim().toUpperCase() || 'EUR', iban);
    const bookingDate = belgianDate(get('Boekingsdatum'), `datum in regel ${line}`);
    const raw: Record<string, string> = {};
    HEADER.forEach((h, k) => {
      const v = fields[k]?.trim();
      if (v) raw[h] = v;
    });
    const t: ParsedTransaction = {
      bookingDate,
      valueDate: get('Valutadatum').trim() === '' ? bookingDate : belgianDate(get('Valutadatum'), `valutadatum in regel ${line}`),
      amountCents: belgianAmountToCents(get('Bedrag'), `bedrag in regel ${line}`),
      counterpartyName: cleanText(get('Naam tegenpartij bevat')),
      counterpartyIban: normalizeIban(get('Rekening tegenpartij')),
      description: joinTexts(get('Mededelingen'), get('Transactie')),
      paymentReference: paymentReferenceIn(get('Mededelingen'), get('Transactie')),
      endToEndId: null,
      mandateId: null,
      bankReference: cleanText([get('Rekeninguittrekselnummer').trim(), get('Transactienummer').trim()].filter(Boolean).join('/')),
      transactionCode: null,
      balanceAfterCents: null,
      raw,
    };
    accounts.set(iban, [...(accounts.get(iban) ?? []), t]);
  }
  if (accounts.size === 0) throw new BankFileError('Het bestand bevat geen transacties.');

  const complete = balance !== null && !filtered && accounts.size === 1 && (until === null || (balanceDate !== null && until >= balanceDate));
  return [...accounts].map(([iban, list]) => {
    // Newest first in the export; a stable sort keeps the order within one day.
    const oldestFirst = list[0]!.bookingDate < list.at(-1)!.bookingDate ? list : [...list].reverse();
    const transactions = oldestFirst.sort((a, b) => (a.bookingDate < b.bookingDate ? -1 : a.bookingDate > b.bookingDate ? 1 : 0));
    const closing = complete ? belgianAmountToCents(balance!.replace(/\s*EUR$/i, ''), 'laatste saldo') : null;
    return {
      format: 'belfius_csv',
      accountIban: iban,
      currency: 'EUR',
      periodStart: transactions[0]!.bookingDate,
      periodEnd: transactions.at(-1)!.bookingDate,
      openingBalanceCents: closing === null ? null : closing - transactions.reduce((a, t) => a + t.amountCents, 0),
      closingBalanceCents: closing,
      transactions,
      ...(closing === null ? { notices: [{ code: 'no_balance', message: 'Uit dit bestand is het eindsaldo van de periode niet af te leiden: Daelder kan niet nagaan of er transacties ontbreken.' }] } : {}),
    };
  });
}
