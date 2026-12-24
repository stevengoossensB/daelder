import { BankFileError, type ParsedStatement, type ParsedTransaction, cleanText, normalizeIban } from '../bank-statement';
import { BELGIAN_EXPORT_IBAN, assertEuro, belgianAmountToCents, belgianDate, paymentReferenceIn, readSemicolonCsv } from './bank-shared';

/**
 * The CSV export of KBC and CBC (KBC Touch, Business Dashboard). The header is Dutch, French or
 * English, but the columns have a fixed order. A file may hold several accounts, each row with its
 * statement number and usually the balance after the transaction.
 */

const COLUMN = { account: 0, holder: 2, currency: 3, statement: 4, date: 5, description: 6, valueDate: 7, amount: 8, balance: 9, counterparty: 12, name: 14, structured: 16, free: 17 } as const;
const FIRST_COLUMN = ['rekeningnummer', 'numéro de compte', 'numero de compte', 'account number', 'accountnumber'];
const MIN_COLUMNS = 12;

export function isKbcCsv(text: string): boolean {
  const header = text.slice(0, 2000).split(/[\r\n]/)[0]!.split(';').map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase());
  return header.length >= MIN_COLUMNS && FIRST_COLUMN.includes(header[0]!);
}

/** The other party of a direct debit or card payment is only in the description. */
function nameInDescription(description: string): string | null {
  const patterns = /DOMICILI/i.test(description)
    ? [/SCHULDEISER\s*:\s*(.+?)\s+REF\./i, /CREANCIER\s*:\s*(.+?)\s+REF\./i]
    : /^(BETALING VIA|PAIEMENT|GELDOPNEMING|RETRAIT)/i.test(description)
      ? [/\d{2}[.:]\d{2} UUR (.+?) MET /i, /\d{2}[.:]\d{2} HEURES? (.+?) AVEC /i]
      : [];
  for (const p of patterns) {
    const m = p.exec(description);
    if (m) return cleanText(m[1]);
  }
  return null;
}

type Row = { statement: string; t: ParsedTransaction };

/** Oldest first: KBC writes the newest first; within one statement the balances decide. */
function inOrder(rows: Row[]): ParsedTransaction[] {
  const list = rows.map((r) => r.t).reverse();
  if (list.length < 2 || list.some((t) => t.balanceAfterCents === null)) return list.sort((a, b) => (a.bookingDate < b.bookingDate ? -1 : a.bookingDate > b.bookingDate ? 1 : 0));
  const before = (t: ParsedTransaction) => t.balanceAfterCents! - t.amountCents;
  const follows = (l: ParsedTransaction[]) => l.every((t, i) => i === 0 || (before(t) === l[i - 1]!.balanceAfterCents && t.bookingDate >= l[i - 1]!.bookingDate));
  if (follows(list)) return list;
  const other = [...list].reverse();
  if (follows(other)) return other;
  const after = new Set(list.map((t) => t.balanceAfterCents));
  const starts = list.filter((t) => !after.has(before(t)));
  if (starts.length !== 1) return list;
  const chain = [starts[0]!];
  const left = list.filter((t) => t !== starts[0]);
  while (left.length) {
    const next = left.findIndex((t) => before(t) === chain.at(-1)!.balanceAfterCents);
    if (next < 0) return list;
    chain.push(...left.splice(next, 1));
  }
  return chain;
}

export function parseKbcCsv(text: string): ParsedStatement[] {
  const [header, ...rows] = readSemicolonCsv(text);
  const accounts = new Map<string, Row[]>();
  for (const { line, fields } of rows) {
    const get = (c: keyof typeof COLUMN) => fields[COLUMN[c]] ?? '';
    const iban = normalizeIban(get('account'));
    if (!iban || !BELGIAN_EXPORT_IBAN.test(iban)) throw new BankFileError(`Ongeldig rekeningnummer in regel ${line}.`);
    assertEuro(get('currency').trim().toUpperCase() || 'EUR', iban);
    const bookingDate = belgianDate(get('date'), `datum in regel ${line}`);
    const description = cleanText(get('description'));
    const free = cleanText(get('free'));
    const raw: Record<string, string> = {};
    header!.fields.forEach((h, k) => {
      const v = fields[k]?.trim();
      if (v) raw[h.trim() || String(k)] = v;
    });
    const t: ParsedTransaction = {
      bookingDate,
      valueDate: get('valueDate').trim() === '' ? bookingDate : belgianDate(get('valueDate'), `valutadatum in regel ${line}`),
      amountCents: belgianAmountToCents(get('amount'), `bedrag in regel ${line}`),
      counterpartyName: cleanText(get('name')) ?? nameInDescription(description ?? ''),
      counterpartyIban: normalizeIban(get('counterparty')),
      description: free && !description?.includes(free) ? [free, description].filter(Boolean).join(' | ') : description,
      paymentReference: paymentReferenceIn(get('structured'), free, description),
      endToEndId: null,
      mandateId: null,
      bankReference: null,
      transactionCode: null,
      balanceAfterCents: get('balance').trim() === '' ? null : belgianAmountToCents(get('balance'), `saldo in regel ${line}`),
      raw,
    };
    accounts.set(iban, [...(accounts.get(iban) ?? []), { statement: get('statement').trim(), t }]);
  }
  if (accounts.size === 0) throw new BankFileError('Het bestand bevat geen transacties.');

  return [...accounts].map(([iban, list]) => {
    const groups = new Map<string, Row[]>();
    for (const r of list) groups.set(r.statement, [...(groups.get(r.statement) ?? []), r]);
    const last = (rs: Row[]) => rs.map((r) => r.t.bookingDate).sort().at(-1)!;
    // Transactions without a statement number are the most recent: they are not on a statement yet.
    const number = (s: string) => (/\d/.test(s) ? Number(s.replace(/\D/g, '')) : Infinity);
    const transactions = [...groups]
      .sort(([a, x], [b, y]) => (last(x) < last(y) ? -1 : last(x) > last(y) ? 1 : number(a) < number(b) ? -1 : number(a) > number(b) ? 1 : 0))
      .flatMap(([, rs]) => inOrder(rs));
    const dates = transactions.map((t) => t.bookingDate).sort();
    const first = transactions[0]!;
    return {
      format: 'kbc_csv',
      accountIban: iban,
      currency: 'EUR',
      periodStart: dates[0]!,
      periodEnd: dates.at(-1)!,
      openingBalanceCents: first.balanceAfterCents === null ? null : first.balanceAfterCents - first.amountCents,
      closingBalanceCents: transactions.at(-1)!.balanceAfterCents,
      transactions,
    };
  });
}
