import { BankFileError, type ParsedStatement, type ParsedTransaction, assertBankDate, cleanText, normalizeIban } from '../bank-statement';
import { type Cents, assertCents } from '../money';
import { assertEuro, joinTexts, paymentReferenceIn } from './bank-shared';

/**
 * CODA, the Febelfin standard for coded statements (version 1 and 2): lines of 128 characters with
 * fixed positions. A file holds one or more statements, possibly of several accounts.
 *
 * - One transaction per movement as it is on the statement. The details of a globalised movement
 *   (detail number other than 0000) add up to it, so they only go into `raw`.
 * - The statements of one account are merged. When one is missing, the balances do not add up and the
 *   import warns (statementWarnings). The same statement twice in a file counts once.
 * - A file that stops halfway a statement is refused, and so is a statement whose movements do not add
 *   up to the totals in its trailer.
 */

const LINE = 128;

/** Header record: zeros, the creation date, the bank and application code 05. */
export function isCoda(text: string): boolean {
  return /^0{5}\d{9}05/.test(text);
}

interface CodaStatement {
  iban: string;
  opening: Cents;
  closing: Cents;
  closingDate: string;
  transactions: ParsedTransaction[];
  /** Records 1 up to 8, to recognise the same statement twice. */
  body: string;
}

interface Movement {
  first: string;
  detail: string;
  second: string | null;
  third: string | null;
  info: { structured: boolean; text: string }[];
}

/** Positions as in the standard: counted from 1, both included. */
const at = (line: string, from: number, to: number) => line.slice(from - 1, to);

function dateAt(line: string, from: number, label: string): string {
  const d = at(line, from, from + 5);
  return assertBankDate(/^\d{6}$/.test(d) ? `20${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}` : d, label);
}

/** A sign (0 credit, 1 debit) and 15 digits, of which three decimals. */
function amountAt(line: string, signAt: number, from: number, label: string): Cents {
  const sign = at(line, signAt, signAt);
  const digits = at(line, from, from + 14);
  if (!/^[01]$/.test(sign) || !/^\d{15}$/.test(digits)) throw new BankFileError(`Ongeldig ${label} in het CODA-bestand.`);
  if (!digits.endsWith('0')) throw new BankFileError(`Ongeldig ${label} in het CODA-bestand: meer dan twee decimalen.`);
  const cents = Number(BigInt(digits.slice(0, 14)));
  assertCents(cents);
  return sign === '1' && cents !== 0 ? -cents : cents;
}

/** An old Belgian account number of twelve digits as IBAN. */
function ibanOfBelgianNumber(number: string): string {
  const check = 98n - (BigInt(`${number}111400`) % 97n);
  return `BE${String(check).padStart(2, '0')}${number}`;
}

/** The account of record 1, by the structure code on position 2. */
function accountOf(line: string): { iban: string; currency: string } {
  const structure = at(line, 2, 2);
  if (structure === '0') {
    const number = at(line, 6, 17);
    if (!/^\d{12}$/.test(number)) throw new BankFileError('Ongeldig rekeningnummer in het CODA-bestand.');
    return { iban: ibanOfBelgianNumber(number), currency: at(line, 19, 21) };
  }
  const iban = normalizeIban(at(line, 6, structure === '2' ? 36 : 39));
  if (!/^[123]$/.test(structure) || !iban || !/^[A-Z0-9]{5,34}$/.test(iban)) throw new BankFileError('Ongeldig rekeningnummer in het CODA-bestand.');
  return { iban, currency: at(line, 40, 42) };
}

/** The structured communication of record 2: type (three digits) and content. */
function structuredCommunicationOf(text: string): { reference: string | null; mandate: string | null; text: string | null } {
  const type = text.slice(0, 3);
  const content = text.slice(3);
  if (type === '101' || type === '102') {
    const reference = paymentReferenceIn(content.slice(0, 12));
    return { reference, mandate: null, text: reference ? null : cleanText(content) };
  }
  if (type === '100') return { reference: paymentReferenceIn(content), mandate: null, text: paymentReferenceIn(content) ? null : cleanText(content) };
  // European direct debit: date, type, scheme, reason, creditor (35), mandate (35), communication (62).
  if (type === '127') {
    const communication = cleanText(content.slice(79, 141));
    return { reference: paymentReferenceIn(communication), mandate: cleanText(content.slice(44, 79)), text: communication };
  }
  return { reference: null, mandate: null, text: cleanText(content) };
}

function transactionOf(m: Movement, details: readonly Movement[]): ParsedTransaction {
  const { first, second, third } = m;
  const bookingDate = dateAt(first, 116, 'boekdatum in het CODA-bestand');
  const value = at(first, 48, 53);
  const communication = at(first, 63, 115) + (second ? at(second, 11, 63) : '') + (third ? at(third, 83, 125) : '');
  const structured = at(first, 62, 62) === '1' ? structuredCommunicationOf(communication) : null;
  const info = m.info.filter((i) => !i.structured).map((i) => i.text).join(' ');
  const text = structured ? structured.text : cleanText(communication);
  const endToEnd = second ? cleanText(at(second, 64, 98)) : null;
  const raw: Record<string, string> = {};
  [first, second, third].forEach((line, i) => {
    if (line) raw[`2.${i + 1}`] = line.trimEnd();
  });
  if (m.info.length) raw['3'] = m.info.map((i) => i.text.trimEnd()).join('\n');
  if (details.length) raw.details = details.map((d) => [d.first, d.second, d.third, ...d.info.map((i) => i.text)].filter(Boolean).map((l) => l!.trimEnd()).join('\n')).join('\n');
  return {
    bookingDate,
    valueDate: /^(0{6}|9{6}| {6})$/.test(value) ? bookingDate : dateAt(first, 48, 'valutadatum in het CODA-bestand'),
    amountCents: amountAt(first, 32, 33, 'bedrag'),
    counterpartyName: third ? cleanText(at(third, 48, 82)) : null,
    // 34 positions for the account, then the currency; some banks shift the currency to the left.
    counterpartyIban: third ? normalizeIban(at(third, 11, 47).trim().split(/\s{2,}|\s(?=[A-Z]{3}$)/)[0]) : null,
    description: joinTexts(text, info),
    paymentReference: structured?.reference ?? paymentReferenceIn(text, info),
    endToEndId: endToEnd && !/^NOT ?PROVIDED$/i.test(endToEnd) ? endToEnd : null,
    mandateId: structured?.mandate ?? null,
    bankReference: cleanText(at(first, 11, 31)),
    transactionCode: cleanText(at(first, 54, 61)),
    balanceAfterCents: null,
    raw,
  };
}

function readStatements(text: string): CodaStatement[] {
  const lines = text.replaceAll('\u001a', '').split(/\r\n|\n|\r/);
  while (lines.length && lines.at(-1)!.trim() === '') lines.pop();
  const out: CodaStatement[] = [];
  let open: { header?: string; movements: Movement[]; body: string[]; closing?: string } | null = null;
  let ended = true;
  const broken = (n: number, why: string) => new BankFileError(`Ongeldig CODA-bestand: ${why} (regel ${n}).`);

  lines.forEach((source, i) => {
    const n = i + 1;
    if (source.length > LINE && source.slice(LINE).trim() !== '') throw broken(n, `de regel heeft ${source.length} tekens in plaats van ${LINE}`);
    const line = source.padEnd(LINE);
    const type = line[0]!;
    if (type === '0') {
      if (open) throw broken(n, 'een nieuw afschrift begint voor het vorige is afgesloten');
      open = { movements: [], body: [] };
      ended = false;
      return;
    }
    if (!open) throw broken(n, 'een regel buiten een afschrift');
    if (type === '9') {
      if (open.header) {
        if (!open.closing) throw broken(n, 'het eindsaldo ontbreekt');
        const { iban, currency } = accountOf(open.header);
        assertEuro(currency, iban);
        const tops = open.movements.filter((m) => m.detail === '0000');
        const all = open.movements;
        const total = (sign: string) => tops.reduce((a, m) => a + (at(m.first, 32, 32) === sign ? BigInt(at(m.first, 33, 47)) : 0n), 0n);
        const transactions = tops.map((m) => transactionOf(m, all.filter((d) => d.detail !== '0000' && at(d.first, 3, 6) === at(m.first, 3, 6))));
        if (String(total('1')).padStart(15, '0') !== at(line, 23, 37) || String(total('0')).padStart(15, '0') !== at(line, 38, 52)) {
          throw broken(n, 'de bewegingen tellen niet op tot de totalen van het afschrift');
        }
        out.push({
          iban,
          opening: amountAt(open.header, 43, 44, 'beginsaldo'),
          closing: amountAt(open.closing, 42, 43, 'eindsaldo'),
          closingDate: dateAt(open.closing, 58, 'datum van het eindsaldo'),
          transactions,
          body: open.body.join('\n'),
        });
      } else if (open.movements.length) throw broken(n, 'het beginsaldo ontbreekt');
      open = null;
      ended = true;
      return;
    }
    open.body.push(line);
    if (type === '1') {
      if (open.header) throw broken(n, 'twee beginsaldi in één afschrift');
      open.header = line;
    } else if (type === '8') {
      if (open.closing) throw broken(n, 'twee eindsaldi in één afschrift');
      open.closing = line;
    } else if (type === '2') {
      const last = open.movements.at(-1);
      if (line[1] === '1') open.movements.push({ first: line, detail: at(line, 7, 10), second: null, third: null, info: [] });
      else if (!last || at(last.first, 3, 10) !== at(line, 3, 10)) throw broken(n, 'een vervolgregel zonder beweging');
      else if (line[1] === '2') last.second = line;
      else if (line[1] === '3') last.third = line;
      else throw broken(n, 'een onbekend soort regel');
    } else if (type === '3') {
      const last = open.movements.at(-1);
      // Information on the statement as a whole has no movement: nothing to keep.
      if (!last) return;
      if (line[1] === '1') last.info.push({ structured: line[39] === '1', text: at(line, 41, 113) });
      else if (last.info.length) last.info.at(-1)!.text += line[1] === '2' ? at(line, 11, 115) : at(line, 11, 100);
    } else if (type !== '4') throw broken(n, 'een onbekend soort regel');
  });
  if (!ended) throw new BankFileError('Het CODA-bestand is onvolledig: het laatste afschrift is niet afgesloten.');
  return out;
}

/** One statement per account, in the order of the file. */
export function parseCoda(text: string): ParsedStatement[] {
  const byAccount = new Map<string, CodaStatement[]>();
  for (const s of readStatements(text)) {
    const list = byAccount.get(s.iban) ?? [];
    if (!list.some((o) => o.body === s.body)) byAccount.set(s.iban, [...list, s]);
  }
  if (byAccount.size === 0) throw new BankFileError('Het CODA-bestand bevat geen afschriften.');
  return [...byAccount].map(([iban, list]) => {
    const sorted = list.sort((a, b) => (a.closingDate < b.closingDate ? -1 : a.closingDate > b.closingDate ? 1 : 0));
    const transactions = sorted.flatMap((s) => s.transactions);
    const dates = transactions.map((t) => t.bookingDate).sort();
    const last = sorted.at(-1)!;
    return {
      format: 'coda',
      accountIban: iban,
      currency: 'EUR',
      // The date of the old balance is the end of the previous statement, so the period starts later.
      periodStart: dates[0] ?? sorted[0]!.closingDate,
      periodEnd: [dates.at(-1) ?? '', last.closingDate].sort().at(-1)!,
      openingBalanceCents: sorted[0]!.opening,
      closingBalanceCents: last.closing,
      transactions,
    };
  });
}
