import { type Cents, assertCents, formatEuro } from './money';
import { addDays, formatDateNl, isIsoDate } from './sales-invoice';

/**
 * The shape every bank source delivers (PLAN.md 5.5): a statement of one account with balances and
 * transactions. File parsers (CAMT.053, the CSV of ING and bunq) produce it today; a PSD2 connection later produces
 * the same type, so the import service only knows this.
 */

/** The formats of Belgian banks are in src/core/belgium. */
export const BANK_FORMATS = ['camt053', 'ing_csv', 'bunq_csv', 'coda', 'kbc_csv', 'belfius_csv', 'argenta_xlsx', 'belfius_card_pdf', 'pleo'] as const;
export type BankFormat = (typeof BANK_FORMATS)[number];

export interface ParsedTransaction {
  bookingDate: string;
  valueDate: string;
  /** Positive is received, negative is paid. */
  amountCents: Cents;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string | null;
  /** Structured creditor reference (betalingskenmerk). */
  paymentReference: string | null;
  endToEndId: string | null;
  mandateId: string | null;
  /** The bank's own reference for the booking. */
  bankReference: string | null;
  transactionCode: string | null;
  /** Balance after this transaction, when the source gives it (ING CSV). */
  balanceAfterCents: Cents | null;
  /** The source fields, for the audit trail. */
  raw: Record<string, string>;
}

export interface ParsedStatement {
  format: BankFormat;
  accountIban: string;
  currency: 'EUR';
  periodStart: string;
  periodEnd: string;
  /** Balance before the first transaction of the period; null when the source has none. */
  openingBalanceCents: Cents | null;
  closingBalanceCents: Cents | null;
  /** Oldest first. */
  transactions: ParsedTransaction[];
  /** The name for a new account, when the file suggests a better one than its number. */
  accountName?: string;
  /** What the user should know about this kind of file; shown with the warnings of the import. */
  notices?: { code: string; message: string }[];
}

/** A file that cannot be read. The message is shown to the user; nothing is imported. */
export class BankFileError extends Error {}

export type StatementWarning =
  | { code: 'balance_mismatch'; message: string; differenceCents: Cents }
  | { code: 'running_balance_gap'; message: string; date: string; differenceCents: Cents }
  | { code: 'continuity_mismatch'; message: string; differenceCents: Cents }
  | { code: 'stored_balance_mismatch'; message: string; differenceCents: Cents }
  | { code: 'part_day_duplicate'; message: string };

// ===== Shared field parsers =====

/** Uppercase without spaces; null for empty. Not checked: banks also send non-IBAN account numbers. */
export function normalizeIban(value: string | null | undefined): string | null {
  const v = (value ?? '').replace(/\s+/g, '').toUpperCase();
  return v === '' ? null : v;
}

/** Collapses whitespace; null for empty. */
export function cleanText(value: string | null | undefined): string | null {
  const v = (value ?? '').replace(/\s+/g, ' ').trim();
  return v === '' ? null : v;
}

/**
 * A bank amount as text into cents, strictly: digits, optionally one decimal separator (`sep`) and
 * one or two decimals, optionally a leading minus. No thousands separators, no floats.
 */
export function bankAmountToCents(text: string, sep: '.' | ',' | '.,', label = 'bedrag'): Cents {
  const t = text.trim();
  const re = sep === '.' ? /^(-?)(\d+)(?:\.(\d{1,2}))?$/ : sep === ',' ? /^(-?)(\d+)(?:,(\d{1,2}))?$/ : /^(-?)(\d+)(?:[.,](\d{1,2}))?$/;
  const m = re.exec(t);
  if (!m) throw new BankFileError(`Ongeldig ${label}: "${t.slice(0, 30)}"`);
  const digits = m[2]!.replace(/^0+(?=\d)/, '');
  if (digits.length > 13) throw new BankFileError(`Ongeldig ${label}: te groot`);
  const value = Number(BigInt(digits) * 100n + BigInt((m[3] ?? '').padEnd(2, '0')));
  assertCents(value);
  const signed = m[1] ? -value : value;
  return signed === 0 ? 0 : signed;
}

export function assertBankDate(value: string | null, label: string): string {
  if (!value || !isIsoDate(value)) throw new BankFileError(`Ongeldige ${label}: "${(value ?? '').slice(0, 20)}"`);
  return value;
}

// ===== Format detection and decoding =====

/** Bytes to text: UTF-8 (BOM removed), or Windows-1252 when the bytes are not valid UTF-8. */
export function decodeBankFile(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  return text.replace(/^\uFEFF/, '');
}

export function detectBankFormat(text: string): 'camt053' | 'ing_csv' | 'bunq_csv' {
  const head = text.replace(/^\uFEFF/, '').trimStart().slice(0, 2000);
  if (head.startsWith('<')) return 'camt053';
  const firstLine = head.split(/\r?\n/)[0] ?? '';
  if (/^"(Date|Datum)"[;,]"(Interest Date|Rentedatum)"[;,]/.test(firstLine)) return 'bunq_csv';
  if (/^"?(Date|Datum)"?[;,]/i.test(firstLine)) return 'ing_csv';
  throw new BankFileError('Onbekend bestand: verwacht een CAMT.053-bestand (xml) of een CSV-export van ING of bunq. Van Belgische banken kan ook: CODA, de CSV-export van KBC/CBC of Belfius, de Excel-export van Argenta en de uitgavenstaat (pdf) van een kredietkaart van Belfius.');
}

// ===== Checks =====

function sum(values: readonly Cents[]): Cents {
  const s = Number(values.reduce((a, v) => a + BigInt(v), 0n));
  assertCents(s);
  return s;
}

/** Internal consistency of a statement: opening plus transactions is closing; running balances follow. */
export function statementWarnings(s: ParsedStatement): StatementWarning[] {
  const out: StatementWarning[] = [];
  let prev: Cents | null = s.openingBalanceCents;
  for (const t of s.transactions) {
    if (t.balanceAfterCents === null) {
      prev = null;
      continue;
    }
    if (prev !== null && prev + t.amountCents !== t.balanceAfterCents) {
      const difference = t.balanceAfterCents - (prev + t.amountCents);
      out.push({ code: 'running_balance_gap', date: t.bookingDate, differenceCents: difference, message: `Het saldo sluit niet aan bij de transactie van ${t.bookingDate}: er ontbreekt een transactie of het bestand is onvolledig.` });
    }
    prev = t.balanceAfterCents;
  }
  if (s.openingBalanceCents !== null && s.closingBalanceCents !== null && out.length === 0) {
    const difference = s.closingBalanceCents - (s.openingBalanceCents + sum(s.transactions.map((t) => t.amountCents)));
    if (difference !== 0) {
      out.push({ code: 'balance_mismatch', differenceCents: difference, message: 'Beginsaldo plus de transacties is niet gelijk aan het eindsaldo: er ontbreekt een transactie of het bestand is onvolledig.' });
    }
  }
  return out;
}

/**
 * Whether two imports of the same account connect: the later opening balance must equal the earlier
 * opening balance plus everything stored between their start dates.
 */
export function continuityWarning(input: {
  earlier: { periodStart: string; openingBalanceCents: Cents | null };
  storedSumBetweenCents: Cents;
  later: { periodStart: string; openingBalanceCents: Cents | null };
}): StatementWarning | null {
  const { earlier, later } = input;
  if (earlier.openingBalanceCents === null || later.openingBalanceCents === null) return null;
  const expected = earlier.openingBalanceCents + input.storedSumBetweenCents;
  const difference = later.openingBalanceCents - expected;
  if (difference === 0) return null;
  return { code: 'continuity_mismatch', differenceCents: difference, message: `Het beginsaldo van ${later.periodStart} sluit niet aan op de transacties die al zijn geïmporteerd: er ontbreken transacties tussen ${earlier.periodStart} en ${later.periodStart}.` };
}

/**
 * The days over which the stored transactions can be checked against a file, and the net amount they
 * must add up to. A CAMT statement covers whole days (FrDtTm-ToDtTm): its whole period. A CSV may start
 * or end in the middle of a day, so only the days strictly between its first and last day count, from
 * the running balance at the end of the first day to the one at the end of the day before the last.
 */
export function storedCheckWindow(s: ParsedStatement): { from: string; to: string; expectedNetCents: Cents } | null {
  if (s.openingBalanceCents === null || s.closingBalanceCents === null) return null;
  if (s.transactions.every((t) => t.balanceAfterCents === null)) {
    return { from: s.periodStart, to: s.periodEnd, expectedNetCents: s.closingBalanceCents - s.openingBalanceCents };
  }
  if (s.transactions.some((t) => t.balanceAfterCents === null)) return null;
  const first = s.transactions[0]!.bookingDate;
  const last = s.transactions.at(-1)!.bookingDate;
  const from = addDays(first, 1);
  const to = addDays(last, -1);
  if (from > to) return null;
  const endOfFirst = s.transactions.filter((t) => t.bookingDate === first).at(-1)!.balanceAfterCents!;
  const endBeforeLast = s.transactions.filter((t) => t.bookingDate < last).at(-1)!.balanceAfterCents!;
  return { from, to, expectedNetCents: endBeforeLast - endOfFirst };
}

/**
 * After an import: the transactions now stored in the check window must add up to what the file says.
 * Catches a transaction wrongly taken for a duplicate, or one stored twice because an earlier file
 * described it differently.
 */
export function storedPeriodWarning(input: { window: { from: string; to: string; expectedNetCents: Cents }; storedSumCents: Cents }): StatementWarning | null {
  const { from, to, expectedNetCents } = input.window;
  const difference = input.storedSumCents - expectedNetCents;
  if (difference === 0) return null;
  return { code: 'stored_balance_mismatch', differenceCents: difference, message: `De opgeslagen transacties van ${from} tot en met ${to} tellen niet op tot wat dit bestand zegt: controleer op dubbele of ontbrekende transacties.` };
}

type FileBalances = Pick<ParsedStatement, 'periodStart' | 'periodEnd' | 'openingBalanceCents' | 'closingBalanceCents'>;

/** A file with the days on which it has a transaction; for an earlier import, the days of which it stored one. */
export type FilePart = FileBalances & { days: readonly string[] };

/** The same file again: the same period and the same balances. */
export function sameFile(a: FileBalances, b: FileBalances): boolean {
  return a.periodStart === b.periodStart && a.periodEnd === b.periodEnd && a.openingBalanceCents === b.openingBalanceCents && a.closingBalanceCents === b.closingBalanceCents;
}

/**
 * The days of which a file and another import of the account seem to hold a part each: one ends on the day the other
 * starts, its closing balance is the opening balance of the other, and both have a transaction on that day (B246). A
 * file without a transaction on the day holds no part of it: its balance is that of the morning or of the evening.
 * Not the same file again. It is no proof: with a balance that comes back to an earlier value of that day the files
 * can overlap after all.
 */
export function sharedDays(file: FilePart, others: readonly FilePart[]): string[] {
  const goesOn = (later: FilePart, earlier: FilePart) => {
    const day = later.periodStart;
    return later.openingBalanceCents !== null && day === earlier.periodEnd && later.openingBalanceCents === earlier.closingBalanceCents && later.days.includes(day) && earlier.days.includes(day);
  };
  const days = others.filter((o) => !sameFile(o, file)).flatMap((o) => [...(goesOn(file, o) ? [file.periodStart] : []), ...(goesOn(o, file) ? [file.periodEnd] : [])]);
  return [...new Set(days)].sort();
}

/**
 * What was skipped as a duplicate on a shared day may be another payment: two equal payments in two part files count as
 * the same one (B246). `skipped` has the transactions of the file that were already stored, without those that an
 * earlier import of this same file stored.
 */
export function partDayWarnings(days: readonly string[], skipped: readonly Pick<ParsedTransaction, 'bookingDate' | 'amountCents'>[]): StatementWarning[] {
  return days.flatMap((day): StatementWarning[] => {
    const amounts = skipped.filter((t) => t.bookingDate === day).map((t) => t.amountCents);
    if (amounts.length === 0) return [];
    const shown = amounts.slice(0, 4).map((cents) => formatEuro(cents));
    const list = new Intl.ListFormat('nl').format(amounts.length > shown.length ? [...shown, `nog ${amounts.length - shown.length}`] : shown);
    const what =
      amounts.length === 1
        ? `is 1 transactie van ${list} overgeslagen als dubbel, maar het kan ook een andere betaling zijn`
        : `zijn ${amounts.length} transacties overgeslagen als dubbel (${list}), maar het kunnen ook andere betalingen zijn`;
    return [
      {
        code: 'part_day_duplicate',
        message:
          `Dit bestand en een eerder bestand lijken elk een deel van ${formatDateNl(day)} te bevatten. Van die dag ${what} met hetzelfde bedrag en dezelfde tegenrekening. ` +
          'Vergelijk het saldo van die dag met je bank. Ontbreekt er iets, importeer dan een bestand waar die hele dag in staat, of de zip van de bank.',
      },
    ];
  });
}

/**
 * Drops transactions before the import start date (they are in the imported history) and moves the
 * opening balance and period start along, so the remaining statement is consistent on its own. When the
 * file ends before the day in front of the start date, its balance on the start date is unknown: no balances.
 */
export function withoutTransactionsBefore(s: ParsedStatement, startDate: string | null): { statement: ParsedStatement; skipped: number } {
  if (!startDate || s.periodStart >= startDate) return { statement: s, skipped: 0 };
  const skipped = s.transactions.filter((t) => t.bookingDate < startDate);
  const kept = s.transactions.filter((t) => t.bookingDate >= startDate);
  const reachesStart = addDays(s.periodEnd, 1) >= startDate;
  return {
    statement: {
      ...s,
      periodStart: s.periodStart > startDate ? s.periodStart : startDate,
      periodEnd: s.periodEnd > startDate ? s.periodEnd : startDate,
      openingBalanceCents: s.openingBalanceCents === null || !reachesStart ? null : s.openingBalanceCents + sum(skipped.map((t) => t.amountCents)),
      closingBalanceCents: reachesStart ? s.closingBalanceCents : null,
      transactions: kept,
    },
    skipped: skipped.length,
  };
}

// ===== Deduplication (PLAN.md 5.5) =====

const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

/** The IBAN of the counter account; empty without one, or when it is another kind of account number. */
export function counterIban(value: string | null): string {
  const iban = normalizeIban(value) ?? '';
  return IBAN_SHAPE.test(iban) ? iban : '';
}

/**
 * The material of the dedupe key: account, booking date, signed amount and counter account. Equal in
 * every format of the same transaction; the service stores its hash. A counter account that is not an
 * IBAN is left out: the CSV gives it, CAMT does not.
 */
export function dedupeKeyMaterial(accountIban: string, t: Pick<ParsedTransaction, 'bookingDate' | 'amountCents' | 'counterpartyIban'>): string {
  return [normalizeIban(accountIban) ?? '', t.bookingDate, String(t.amountCents), counterIban(t.counterpartyIban)].join('|');
}

/**
 * Pairs the transactions of a file (`wanted`) with the stored ones that have the same key, by counter
 * account. The same counter account goes first, then one that is missing on either side (CAMT), then any
 * other; each time the first stored one that is left. Returns per wanted one the index of the stored one,
 * or -1. Every index only moves forward, so thousands of equal transactions stay quick.
 */
export function pairWithStored(stored: readonly (string | null)[], wanted: readonly (string | null)[]): number[] {
  const out = wanted.map(() => -1);
  const taken = stored.map(() => false);
  const queue = (indexes: readonly number[]) => {
    let at = 0;
    return () => {
      while (at < indexes.length && taken[indexes[at]!]) at++;
      return indexes[at] ?? -1;
    };
  };
  const byAccount = new Map<string | null, number[]>();
  stored.forEach((account, i) => {
    const list = byAccount.get(account);
    if (list) list.push(i);
    else byAccount.set(account, [i]);
  });
  const same = new Map([...byAccount].map(([account, indexes]) => [account, queue(indexes)]));
  const any = queue(stored.map((_, i) => i));
  const missing = queue(stored.flatMap((account, i) => (account ? [] : [i])));
  for (const next of [(account: string | null) => same.get(account)?.() ?? -1, (account: string | null) => (account ? missing() : any()), () => any()]) {
    wanted.forEach((account, i) => {
      if (out[i] !== -1) return;
      const at = next(account);
      if (at === -1) return;
      out[i] = at;
      taken[at] = true;
    });
  }
  return out;
}

/** The sequence number of each key within one file: 0 for the first occurrence, then 1, 2, ... */
export function assignDedupeSequence(keys: readonly string[]): number[] {
  const seen = new Map<string, number>();
  return keys.map((k) => {
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return n;
  });
}
