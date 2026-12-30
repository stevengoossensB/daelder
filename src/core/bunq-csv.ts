import { BankFileError, type ParsedStatement, type ParsedTransaction, assertBankDate, bankAmountToCents, cleanText, normalizeIban } from './bank-statement';
import { type Cents } from './money';

/**
 * The CSV export of bunq: seven columns, every field between quotes, a comma or a semicolon in between, English or
 * (older) Dutch column names. Dates as yyyy-mm-dd, amounts with a sign and two decimals. No balance, no currency and
 * nothing that is unique per row, so only the dedupe key recognises a transaction that was imported before.
 *
 * It is not proper CSV: quotes inside a name are not doubled, and in October 2026 the description had two quotes on
 * each side for some weeks. So the first five fields, which never have a quote in them, are read strictly, and the
 * rest of the row is divided into name and description afterwards.
 */

const COLUMNS = ['Date', 'Interest Date', 'Amount', 'Account', 'Counterparty', 'Name', 'Description'] as const;
const DUTCH_COLUMNS = ['Datum', 'Rentedatum', 'Bedrag', 'Rekening', 'Tegenrekening', 'Naam', 'Omschrijving'];

/** Far more than a name (70) and a description (140) of a SEPA payment. Every field is stored with every transaction. */
const MAX_ROW_LENGTH = 4000;

interface Row {
  line: number;
  text: string;
}

/** The rows with the line they start on. A row goes over several lines when its description does. */
function rowsOf(lines: readonly string[], sep: string): Row[] {
  const starts = new RegExp(`^"\\d{4}-\\d{2}-\\d{2}"${sep}`);
  const unreadable = (line: number) => new BankFileError(`Regel ${line} is niet te lezen. Exporteer het bestand opnieuw uit bunq.`);
  const rows: Row[] = [];
  let open: { line: number; parts: string[]; length: number } | null = null;
  for (let i = 1; i < lines.length; i++) {
    const text = lines[i]!;
    if (open) {
      // The next transaction would otherwise become a part of this description.
      if (starts.test(text)) throw unreadable(open.line);
    } else {
      if (text.trim() === '') continue;
      open = { line: i + 1, parts: [], length: 0 };
    }
    open.parts.push(text);
    open.length += text.length + 1;
    if (open.length > MAX_ROW_LENGTH) throw unreadable(open.line);
    // With only one field this is not the end of the row, but then reading it says so.
    if (/"\s*$/.test(text.slice(-20))) {
      rows.push({ line: open.line, text: open.parts.join('\n').trimEnd() });
      open = null;
    }
  }
  if (open) throw unreadable(open.line);
  return rows;
}

/** Whether every quote in the text is doubled, as it should be. */
const isEscaped = (text: string) => !/"/.test(text.replaceAll('""', ''));

function unescape(text: string): string {
  return isEscaped(text) ? text.replaceAll('""', '"') : text;
}

/** Name and description from `name","description`. The first place where what follows is a proper field divides them. */
function nameAndDescription(text: string, sep: string): [string, string] | null {
  const between = `"${sep}"`;
  const places: number[] = [];
  for (let at = text.indexOf(between); at !== -1 && places.length < 20; at = text.indexOf(between, at + 1)) places.push(at);
  if (places.length === 0) return null;
  const at = places.find((p) => isEscaped(text.slice(p + between.length))) ?? places[0]!;
  const description = text.slice(at + between.length);
  // October 2026: ""description"".
  const wrapped = !isEscaped(description) && /^"[^]*"$/.test(description);
  return [unescape(text.slice(0, at)), unescape(wrapped ? description.slice(1, -1) : description)];
}

/** "-1.234,56", "1,234.56" or without the separator for thousands. Always two decimals, so 1.234 cannot be both. */
function amountToCents(text: string, label: string): Cents {
  const m = /^(-?)(\d{1,3}(?:\.\d{3})+|\d+),(\d\d)$/.exec(text) ?? /^(-?)(\d{1,3}(?:,\d{3})+|\d+)\.(\d\d)$/.exec(text);
  if (!m) throw new BankFileError(`Ongeldig ${label}: "${text.slice(0, 30)}"`);
  return bankAmountToCents(`${m[1]}${m[2]!.replace(/[.,]/g, '')}.${m[3]}`, '.', label);
}

export function parseBunqCsv(text: string): ParsedStatement {
  const lines = text.replace(/^\uFEFF/, '').trimStart().split(/\r?\n/);
  const header = lines[0]!.trim();
  if (header === '') throw new BankFileError('Het bestand is leeg.');
  const sep = [',', ';'].find((s) => [COLUMNS, DUTCH_COLUMNS].some((names) => header === names.map((n) => `"${n}"`).join(s)));
  if (!sep) throw new BankFileError(`Onbekend CSV-formaat: verwacht de kolommen ${COLUMNS.join(', ')} van bunq.`);

  const fields = new RegExp(`^${`"([^"]*)"${sep}`.repeat(5)}"([^]*)"$`);
  let account: string | null = null;
  const transactions = rowsOf(lines, sep).map(({ line, text: row }): ParsedTransaction => {
    const m = fields.exec(row);
    const rest = m && nameAndDescription(m[6]!, sep);
    if (!rest) throw new BankFileError(`Regel ${line} is niet te lezen: verwacht ${COLUMNS.length} velden tussen aanhalingstekens.`);
    const values = [...m.slice(1, 6), ...rest];
    const [date, interestDate, amount, own, counterparty] = values.map((v) => v.trim()) as [string, string, string, string, string];
    const iban = normalizeIban(own);
    if (!iban) throw new BankFileError(`Regel ${line} heeft geen rekeningnummer.`);
    if (account !== null && iban !== account) throw new BankFileError('Het bestand bevat transacties van meer dan één rekening. Exporteer per rekening.');
    account = iban;
    const bookingDate = assertBankDate(date, `datum in regel ${line}`);
    return {
      bookingDate,
      valueDate: assertBankDate(interestDate || bookingDate, `rentedatum in regel ${line}`),
      amountCents: amountToCents(amount, `bedrag in regel ${line}`),
      counterpartyName: cleanText(rest[0]),
      counterpartyIban: normalizeIban(counterparty),
      description: cleanText(rest[1]),
      paymentReference: null,
      endToEndId: null,
      mandateId: null,
      bankReference: null,
      transactionCode: null,
      balanceAfterCents: null,
      raw: Object.fromEntries(COLUMNS.flatMap((name, i) => (values[i] ? [[name, values[i]]] : []))),
    };
  });
  if (transactions.length === 0) throw new BankFileError('Het bestand bevat geen transacties.');

  if (transactions[0]!.bookingDate > transactions.at(-1)!.bookingDate) transactions.reverse();
  transactions.sort((a, b) => (a.bookingDate < b.bookingDate ? -1 : a.bookingDate > b.bookingDate ? 1 : 0));
  return {
    format: 'bunq_csv',
    accountIban: account!,
    currency: 'EUR',
    periodStart: transactions[0]!.bookingDate,
    periodEnd: transactions.at(-1)!.bookingDate,
    openingBalanceCents: null,
    closingBalanceCents: null,
    transactions,
  };
}
