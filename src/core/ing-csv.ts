import {
  BankFileError,
  type ParsedStatement,
  type ParsedTransaction,
  assertBankDate,
  bankAmountToCents,
  cleanText,
  normalizeIban,
} from './bank-statement';
import { type Cents } from './money';

/**
 * The CSV export of ING (PLAN.md 2), with English or Dutch column headers, separated by semicolons
 * (current export) or commas (older export), every field quoted. Dates as yyyymmdd, amounts with a
 * decimal comma and no thousands separator, newest row first. The file has no unique id per row and
 * no header totals; the running balance ("Resulting balance", when present) is the check.
 */

const COLUMNS = {
  date: ['date', 'datum'],
  name: ['name / description', 'naam / omschrijving'],
  account: ['account', 'rekening'],
  counterparty: ['counterparty', 'tegenrekening'],
  code: ['code'],
  direction: ['debit/credit', 'af bij'],
  amount: ['amount (eur)', 'bedrag (eur)'],
  type: ['transaction type', 'mutatiesoort'],
  notes: ['notifications', 'mededelingen'],
  balance: ['resulting balance', 'saldo na mutatie'],
  tag: ['tag'],
} as const;
type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = ['date', 'name', 'account', 'counterparty', 'code', 'direction', 'amount', 'type', 'notes'];

/** RFC 4180-style fields: quotes around fields, doubled quotes inside. Returns rows of fields. */
function readCsv(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') {
      if (field !== '' || wasQuoted) throw new BankFileError(`Ongeldig aanhalingsteken in regel ${rows.length + 1}.`);
      quoted = true;
      wasQuoted = true;
    } else if (c === sep) {
      row.push(field);
      field = '';
      wasQuoted = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
      wasQuoted = false;
    } else {
      if (wasQuoted) throw new BankFileError(`Tekst na een aanhalingsteken in regel ${rows.length + 1}.`);
      field += c;
    }
  }
  if (quoted) throw new BankFileError('Het bestand eindigt binnen een veld tussen aanhalingstekens.');
  row.push(field);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

/** Labels in the notifications text, English and Dutch. Order matters: longer labels first. */
const LABELS: [RegExp, string][] = [
  [/Mandate ID|Machtiging ID/, 'mandate'],
  [/Creditor ID|Incassant ID/, 'creditor'],
  [/Value date|Valutadatum/, 'valueDate'],
  [/Date\/time|Datum\/Tijd/, 'dateTime'],
  [/Description|Omschrijving/, 'description'],
  [/Reference|Kenmerk/, 'reference'],
  [/Name|Naam/, 'name'],
  [/IBAN/, 'iban'],
];
const LABEL_RE = new RegExp(`(?:^|\\s)(${LABELS.map(([r]) => r.source).join('|')}):\\s?`, 'g');

function labelsOf(notes: string): Map<string, string> {
  const found: { key: string; start: number; valueStart: number }[] = [];
  for (const m of notes.matchAll(LABEL_RE)) {
    const label = m[1]!;
    const key = LABELS.find(([r]) => new RegExp(`^(?:${r.source})$`).test(label))![1];
    found.push({ key, start: m.index!, valueStart: m.index! + m[0].length });
  }
  const out = new Map<string, string>();
  found.forEach((f, i) => {
    const value = notes.slice(f.valueStart, found[i + 1]?.start ?? notes.length).trim();
    if (!out.has(f.key) && value) out.set(f.key, value);
  });
  return out;
}

/** "27/12/2025" or "27-12-2025" (first token of the value) to ISO. */
function dmyToIso(value: string | undefined): string | null {
  const m = value ? /^(\d\d)[/-](\d\d)[/-](\d{4})\b/.exec(value) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** The notifications without a value date at the very end. No regex: one that backtracks can keep the server busy for minutes. */
function withoutValueDate(notes: string): string {
  const [at, label] = ['Value date:', 'Valutadatum:'].map((l) => [notes.lastIndexOf(l), l] as const).sort((a, b) => b[0] - a[0])[0]!;
  if (at < 0) return notes;
  const rest = notes.slice(at + label.length).trim();
  return rest === '' || /\s/.test(rest) ? notes : notes.slice(0, at);
}

/** ING has 11 columns with short names. Every name is stored with every transaction, so they may not be anything. */
const MAX_COLUMNS = 20;
const MAX_HEADER_LENGTH = 40;

export function parseIngCsv(text: string): ParsedStatement {
  const clean = text.replace(/^\uFEFF/, '');
  if (clean.trim() === '') throw new BankFileError('Het bestand is leeg.');
  const firstLine = clean.slice(0, clean.search(/\r?\n|$/));
  const sep = firstLine.includes(';') ? ';' : ',';
  const rows = readCsv(clean, sep);
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  if (header.length > MAX_COLUMNS || rows[0]!.some((h) => h.length > MAX_HEADER_LENGTH)) throw new BankFileError('Onbekend CSV-formaat: te veel of te lange kolomnamen.');
  const index = {} as Record<Column, number>;
  for (const [col, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    index[col] = header.findIndex((h) => names.includes(h));
  }
  const missing = REQUIRED.filter((c) => index[c] < 0);
  if (missing.length) throw new BankFileError(`Onbekend CSV-formaat: de kolom ${COLUMNS[missing[0]!][1]} ontbreekt.`);
  if (rows.length < 2) throw new BankFileError('Het bestand bevat geen transacties.');

  let account: string | null = null;
  const parsed = rows.slice(1).map((r, i): ParsedTransaction => {
    const line = i + 2;
    if (r.length !== header.length) throw new BankFileError(`Regel ${line} heeft ${r.length} velden in plaats van ${header.length}.`);
    const get = (c: Column) => (index[c] >= 0 ? (r[index[c]] ?? '') : '');
    const d = /^(\d{4})(\d\d)(\d\d)$/.exec(get('date').trim());
    const bookingDate = assertBankDate(d ? `${d[1]}-${d[2]}-${d[3]}` : get('date'), `datum in regel ${line}`);
    const iban = normalizeIban(get('account'));
    if (!iban) throw new BankFileError(`Regel ${line} heeft geen rekeningnummer.`);
    if (account && iban !== account) throw new BankFileError('Het bestand bevat transacties van meer dan één rekening. Exporteer per rekening.');
    account = iban;
    const dir = get('direction').trim().toLowerCase();
    let amount = bankAmountToCents(get('amount'), '.,', `bedrag in regel ${line}`);
    if (amount < 0) throw new BankFileError(`Negatief bedrag in regel ${line}.`);
    if (dir === 'debit' || dir === 'af') amount = amount === 0 ? 0 : -amount;
    else if (dir !== 'credit' && dir !== 'bij') throw new BankFileError(`Onbekende waarde in de kolom Af/Bij (Debit/credit) in regel ${line}.`);
    const balanceText = get('balance').trim();
    const notes = cleanText(get('notes')) ?? '';
    const labels = labelsOf(notes);
    const valueDate = dmyToIso(labels.get('valueDate')) ?? bookingDate;
    const description = labels.get('description') ?? cleanText(withoutValueDate(notes));
    const raw: Record<string, string> = {};
    rows[0]!.forEach((h, k) => {
      if (r[k]) raw[h.trim()] = r[k]!;
    });
    return {
      bookingDate,
      valueDate: assertBankDate(valueDate, `valutadatum in regel ${line}`),
      amountCents: amount,
      counterpartyName: cleanText(get('name')),
      counterpartyIban: normalizeIban(get('counterparty')),
      description: description ?? null,
      paymentReference: null,
      endToEndId: labels.get('reference') ?? null,
      mandateId: labels.get('mandate') ?? null,
      bankReference: null,
      transactionCode: cleanText(get('code')),
      balanceAfterCents: balanceText === '' ? null : bankAmountToCents(balanceText, '.,', `saldo in regel ${line}`),
      raw,
    };
  });

  const transactions = chronological(parsed);
  const first = transactions[0]!;
  const last = transactions.at(-1)!;
  const opening: Cents | null = first.balanceAfterCents === null ? null : first.balanceAfterCents - first.amountCents;
  return {
    format: 'ing_csv',
    accountIban: account!,
    currency: 'EUR',
    periodStart: first.bookingDate,
    periodEnd: last.bookingDate,
    openingBalanceCents: opening,
    closingBalanceCents: last.balanceAfterCents,
    transactions,
  };
}

/** ING writes the newest row first. A file in date order is kept as is; on one day the balances decide. */
function chronological(rows: ParsedTransaction[]): ParsedTransaction[] {
  const first = rows[0]!.bookingDate;
  const last = rows.at(-1)!.bookingDate;
  if (first < last) return rows;
  if (first > last) return [...rows].reverse();
  const reversed = [...rows].reverse();
  const follows = (list: ParsedTransaction[]) =>
    list.every((t, i) => i === 0 || t.balanceAfterCents === null || list[i - 1]!.balanceAfterCents === null || list[i - 1]!.balanceAfterCents! + t.amountCents === t.balanceAfterCents);
  return follows(reversed) || !follows(rows) ? reversed : rows;
}
