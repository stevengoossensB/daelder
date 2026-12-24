import { BankFileError, type ParsedStatement, type ParsedTransaction, cleanText, normalizeIban } from '../bank-statement';
import { type Cents, assertCents } from '../money';
import { addDays } from '../sales-invoice';
import { BELGIAN_EXPORT_IBAN, assertEuro, belgianAmountToCents, belgianDate, joinTexts, paymentReferenceIn } from './bank-shared';
import { readXlsx } from './xlsx';

/** The Excel export of Argenta: one table, no balances. */

const HEADER = ['Rekening', 'Boekdatum', 'Valutadatum', 'Referentie', 'Beschrijving', 'Bedrag', 'Munt', 'Verrichtingsdatum', 'Rekening tegenpartij', 'Naam tegenpartij', 'Mededeling'];

/** A date as text, or as the number of days Excel counts from 30 December 1899. */
function excelDate(text: string, label: string): string {
  return /^\d{4,5}(\.0*)?$/.test(text.trim()) ? addDays('1899-12-30', parseInt(text, 10)) : belgianDate(text, label);
}

/**
 * An amount cell. Excel stores a number as the shortest text of a binary fraction, sometimes with noise
 * ("-221.72000000000003") or an exponent. Rounded on the decimals; a real third decimal is refused.
 */
export function excelAmountToCents(text: string, label: string): Cents {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,2}))?$/.exec(text.trim());
  if (!m || ((m[3] ?? '').length <= 2 && !m[4])) return belgianAmountToCents(text, label);
  const exponent = Number(m[4] ?? 0);
  // In units of 10^-20: enough for every digit Excel writes.
  const shift = 20 + exponent - (m[3] ?? '').length;
  const digits = BigInt(m[2]! + (m[3] ?? ''));
  const units = shift >= 0 ? digits * 10n ** BigInt(shift) : digits / 10n ** BigInt(-shift);
  const cent = 10n ** 18n;
  const rounded = (units + cent / 2n) / cent;
  const noise = units - rounded * cent;
  if ((noise < 0n ? -noise : noise) > cent / 10_000n) throw new BankFileError(`Ongeldig ${label}: meer dan twee decimalen.`);
  const value = Number(rounded);
  assertCents(value);
  return m[1] && value !== 0 ? -value : value;
}

export function parseArgentaXlsx(workbook: ReadonlyMap<string, string>): ParsedStatement[] {
  const rows = readXlsx(workbook).find((sheet) => HEADER.every((h, i) => cleanText(sheet[0]?.[i]) === h));
  if (!rows) throw new BankFileError('Onbekend Excel-bestand: verwacht de export van Argenta.');
  const accounts = new Map<string, ParsedTransaction[]>();
  rows.slice(1).forEach((cells, i) => {
    if (cells.every((c) => c.trim() === '')) return;
    const line = i + 2;
    const get = (name: string) => cells[HEADER.indexOf(name)] ?? '';
    const iban = normalizeIban(get('Rekening'));
    if (!iban || !BELGIAN_EXPORT_IBAN.test(iban)) throw new BankFileError(`Ongeldig rekeningnummer in rij ${line}.`);
    assertEuro(get('Munt').trim().toUpperCase() || 'EUR', iban);
    const bookingDate = excelDate(get('Boekdatum'), `datum in rij ${line}`);
    const t: ParsedTransaction = {
      bookingDate,
      valueDate: get('Valutadatum').trim() === '' ? bookingDate : excelDate(get('Valutadatum'), `valutadatum in rij ${line}`),
      amountCents: excelAmountToCents(get('Bedrag'), `bedrag in rij ${line}`),
      counterpartyName: cleanText(get('Naam tegenpartij')),
      counterpartyIban: normalizeIban(get('Rekening tegenpartij')),
      description: joinTexts(get('Mededeling'), get('Beschrijving')),
      paymentReference: paymentReferenceIn(get('Mededeling')),
      endToEndId: null,
      mandateId: null,
      bankReference: cleanText(get('Referentie')),
      transactionCode: null,
      balanceAfterCents: null,
      raw: Object.fromEntries(HEADER.map((h, k) => [h, cells[k]?.trim() ?? '']).filter(([, v]) => v !== '')),
    };
    accounts.set(iban, [...(accounts.get(iban) ?? []), t]);
  });
  if (accounts.size === 0) throw new BankFileError('Het bestand bevat geen transacties.');
  return [...accounts].map(([iban, list]) => {
    const oldestFirst = list[0]!.bookingDate > list.at(-1)!.bookingDate ? [...list].reverse() : list;
    const transactions = oldestFirst.sort((a, b) => (a.bookingDate < b.bookingDate ? -1 : a.bookingDate > b.bookingDate ? 1 : 0));
    return {
      format: 'argenta_xlsx',
      accountIban: iban,
      currency: 'EUR',
      periodStart: transactions[0]!.bookingDate,
      periodEnd: transactions.at(-1)!.bookingDate,
      openingBalanceCents: null,
      closingBalanceCents: null,
      transactions,
      notices: [{ code: 'no_balance', message: 'De export van Argenta bevat geen saldo: Daelder kan niet nagaan of er transacties ontbreken.' }],
    };
  });
}
