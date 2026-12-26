import { BankFileError, type ParsedStatement, type ParsedTransaction, cleanText } from '../bank-statement';
import { type Cents } from '../money';
import { excelAmountToCents, excelDate } from './argenta-xlsx';
import { assertEuro, joinTexts, readCsv } from './bank-shared';

/**
 * The generic export of Pleo, as csv or Excel (docs/beslissingen-belgie.md BE41). Pleo is a prepaid wallet: an account of its
 * own, filled by a transfer from the bank. The file has no account number, so the wallet gets a fixed one.
 */

const ACCOUNT = 'PLEOPORTEFEUILLE';
const REQUIRED = ['Date', 'Receipt', 'Amount', 'Currency', 'Source description', 'Current balance'];

const isHeader = (cells: readonly string[]) => REQUIRED.every((h) => cells.some((c) => c.trim() === h));
const firstLine = (text: string) => text.replace(/^\uFEFF/, '').slice(0, 2000).split(/[\r\n]/)[0]!;
const separatorOf = (text: string) => (firstLine(text).includes(';') ? ';' : ',');

export function isPleoCsv(text: string): boolean {
  return isHeader(firstLine(text).split(separatorOf(text)).map((c) => c.replace(/^"|"$/g, '')));
}

export function parsePleoCsv(text: string): ParsedStatement[] {
  return parsePleoRows(readCsv(text.replace(/^\uFEFF/, ''), separatorOf(text)).map((r) => r.fields));
}

/** The sheet of a workbook that is a Pleo export, or null. Notes may stand above the header or on other sheets. */
export function pleoSheet(sheets: readonly string[][][]): string[][] | null {
  for (const rows of sheets) {
    const at = rows.slice(0, 10).findIndex(isHeader);
    if (at >= 0) return rows.slice(at);
  }
  return null;
}

export function parsePleoRows(rows: readonly string[][]): ParsedStatement[] {
  const header = rows[0]!.map((h) => h.trim());
  const read = rows.slice(1).flatMap((cells, i) => {
    if (cells.every((c) => c.trim() === '')) return [];
    const line = i + 2;
    const get = (name: string) => (cells[header.indexOf(name)] ?? '').trim();
    assertEuro(get('Currency').toUpperCase(), 'Pleo');
    const date = excelDate(get('Date'), `datum in rij ${line}`);
    const merchant = cleanText(get('Source description'));
    const [original, currency] = [get('Orig. amount'), get('Orig. currency').toUpperCase()];
    const raw: Record<string, string> = {};
    header.forEach((h, k) => {
      const v = cells[k]?.trim();
      if (v) raw[h || String(k)] = v;
    });
    raw.Receipt = get('Receipt').replace(/\.0+$/, '');
    const t: ParsedTransaction = {
      bookingDate: date,
      valueDate: date,
      amountCents: excelAmountToCents(get('Amount'), `bedrag in rij ${line}`),
      counterpartyName: merchant,
      counterpartyIban: null,
      description: joinTexts(get('Text'), merchant, currency && currency !== 'EUR' ? `${original} ${currency}` : null),
      paymentReference: null,
      endToEndId: null,
      mandateId: null,
      bankReference: null,
      transactionCode: null,
      balanceAfterCents: get('Current balance') === '' ? null : excelAmountToCents(get('Current balance'), `saldo in rij ${line}`),
      raw,
    };
    return [t];
  });
  if (read.length === 0) throw new BankFileError('In de export van Pleo staan geen transacties.');

  // Pleo writes an expense as a positive amount that lowers the balance. The running balance proves the sign and the order.
  const oldestFirst = [read, [...read].reverse()];
  const fits = (list: ParsedTransaction[], sign: 1 | -1) => list.every((t, i) => t.balanceAfterCents !== null && (i === 0 || list[i - 1]!.balanceAfterCents! + sign * t.amountCents === t.balanceAfterCents));
  const proven = read.length > 1 ? ([-1, 1] as const).flatMap((sign) => oldestFirst.filter((l) => l[0]!.bookingDate <= l.at(-1)!.bookingDate && fits(l, sign)).map((list) => ({ sign, list }))) : [];
  const certain = proven[0] && proven.every((p) => p.sign === proven[0]!.sign) ? proven[0] : null;
  const sign = certain?.sign ?? -1;
  const signed = (cents: Cents) => (cents === 0 ? 0 : sign * cents);
  const list = certain?.list ?? [...read].sort((a, b) => a.bookingDate.localeCompare(b.bookingDate));
  const transactions = list.map((t) => ({ ...t, amountCents: signed(t.amountCents), balanceAfterCents: certain ? t.balanceAfterCents : null }));
  const first = transactions[0]!;
  return [{
    format: 'pleo',
    accountIban: ACCOUNT,
    accountName: 'Pleo',
    currency: 'EUR',
    periodStart: first.bookingDate,
    periodEnd: transactions.at(-1)!.bookingDate,
    openingBalanceCents: certain ? first.balanceAfterCents! - first.amountCents : null,
    closingBalanceCents: certain ? transactions.at(-1)!.balanceAfterCents : null,
    transactions,
    notices: certain ? [] : [{ code: 'pleo_balance', message: 'Het lopende saldo in de export van Pleo bewijst niet welke bedragen uitgaven zijn. De app leest een positief bedrag als uitgave: kijk na of dat klopt.' }],
  }];
}

/** Pleo names a receipt after its number: "1000123 - Hosting.pdf". */
export function receiptNumberOf(filename: string): string | null {
  return /^(\d{5,})(?!\d)/.exec(filename.split('/').at(-1)!.replace(/^\.+/, ''))?.[1] ?? null;
}

/** Pairs receipts with payments by number. A number that more payments or different files have is not certain. */
export function pairReceipts(payments: readonly { id: string; receipt: string | null }[], files: readonly { name: string; hash: string }[]): { pairs: { paymentId: string; receiptNumber: string; file: number }[]; skipped: { name: string; reason: string }[] } {
  const pairs: { paymentId: string; receiptNumber: string; file: number }[] = [];
  const skipped: { name: string; reason: string }[] = [];
  files.forEach((f, i) => {
    const number = receiptNumberOf(f.name);
    const skip = (reason: string) => skipped.push({ name: f.name, reason });
    if (!number) return skip('De bestandsnaam begint niet met een bonnummer van Pleo.');
    const same = files.filter((o) => receiptNumberOf(o.name) === number);
    if (same.some((o) => o.hash !== f.hash)) return skip(`Er zijn verschillende bestanden met nummer ${number}.`);
    const found = payments.filter((p) => p.receipt === number);
    if (found.length === 0) return skip(`Er is geen betaling van Pleo met nummer ${number}.`);
    if (found.length > 1) return skip(`Nummer ${number} hoort bij ${found.length} betalingen.`);
    if (same[0] === f) pairs.push({ paymentId: found[0]!.id, receiptNumber: number, file: i });
  });
  return { pairs, skipped };
}
