import { BankFileError, type ParsedStatement, type ParsedTransaction, decodeBankFile, detectBankFormat } from './bank-statement';
import { parseArgentaXlsx } from './belgium/argenta-xlsx';
import { isBelfiusCardStatement, parseBelfiusCardStatement } from './belgium/belfius-card-pdf';
import { isBelfiusCsv, parseBelfiusCsv } from './belgium/belfius-csv';
import { isCoda, parseCoda } from './belgium/coda';
import { isKbcCsv, parseKbcCsv } from './belgium/kbc-csv';
import { isPleoCsv, parsePleoCsv, parsePleoRows, pleoSheet } from './belgium/pleo';
import { readXlsx } from './belgium/xlsx';
import { camt053Statements, joinStatements, parseCamt053 } from './camt053';
import { parseBunqCsv } from './bunq-csv';
import { parseIngCsv } from './ing-csv';

const CSV_PARSERS = { ing_csv: parseIngCsv, bunq_csv: parseBunqCsv };

/** Parses a bank file of any supported format. Throws BankFileError; never returns half a statement. */
export function parseBankFile(bytes: Uint8Array): ParsedStatement {
  if (bytes.length === 0) throw new BankFileError('Het bestand is leeg.');
  const text = decodeBankFile(bytes);
  const format = detectBankFormat(text);
  const statement = format === 'camt053' ? parseCamt053(text) : CSV_PARSERS[format](text);
  return { ...statement, transactions: statement.transactions.map(withShortText) };
}

/** For all files of one import together: they are stored in one transaction of the database. */
const MAX_TRANSACTIONS = 50_000;

export interface BankFile {
  /** Shown with an error, so the user knows which one of many it is. */
  name: string;
  bytes: Uint8Array;
}

/**
 * Parses files that were downloaded together, such as the contents of a zip: a file per day, a file per account
 * or both (B217). Gives one statement per account, sorted by IBAN. Throws BankFileError when any of them cannot
 * be read or when a statement in between is missing; never returns a part.
 */
export function parseBankFiles(files: readonly BankFile[]): ParsedStatement[] {
  if (files.length === 0) throw new BankFileError('Er zit geen bankbestand in: verwacht een CAMT.053-bestand (xml) of een CSV-export van ING of bunq.');
  const byAccount = new Map<string, ParsedStatement[]>();
  let transactions = 0;
  for (const { name, bytes } of files) {
    try {
      if (bytes.length === 0) throw new BankFileError('Het bestand is leeg.');
      const text = decodeBankFile(bytes);
      const format = detectBankFormat(text);
      for (const s of format === 'camt053' ? camt053Statements(text) : [CSV_PARSERS[format](text)]) {
        transactions += s.transactions.length;
        const list = byAccount.get(s.accountIban);
        if (list) list.push(s);
        else byAccount.set(s.accountIban, [s]);
      }
    } catch (e) {
      if (e instanceof BankFileError && files.length > 1) throw new BankFileError(`${name}: ${e.message}`);
      throw e;
    }
    if (transactions > MAX_TRANSACTIONS) throw new BankFileError('Er zitten meer dan 50.000 transacties in. Download een kortere periode en lees die een voor een in.');
  }
  return [...byAccount.keys()].sort().map((iban) => {
    const statements = byAccount.get(iban)!;
    // A CSV has no period of its own: two of them may overlap, and then nothing shows what is double.
    if (statements.length > 1 && statements.some((s) => s.format !== 'camt053')) {
      throw new BankFileError(`Er is meer dan één bestand van rekening ${iban}. Kies de bestanden los van elkaar.`);
    }
    const statement = joinStatements(statements);
    return { ...statement, transactions: statement.transactions.map(withShortText) };
  });
}

const cut = (s: string | null, max: number) => s?.slice(0, max) ?? null;

/** Text that is searched and shown again later has a limit; the whole text stays in `raw`. References have 35 characters in SEPA. */
function withShortText(t: ParsedTransaction): ParsedTransaction {
  return {
    ...t,
    counterpartyName: cut(t.counterpartyName, 500),
    counterpartyIban: cut(t.counterpartyIban, 100),
    description: cut(t.description, 2000),
    paymentReference: cut(t.paymentReference, 500),
    endToEndId: cut(t.endToEndId, 500),
    mandateId: cut(t.mandateId, 500),
    bankReference: cut(t.bankReference, 500),
    transactionCode: cut(t.transactionCode, 500),
  };
}

export const isPdf = (bytes: Uint8Array) => bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

export const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

/** What the caller unpacks from a PDF or an Excel workbook, because that is no pure function. */
export interface UnpackedFile {
  /** One or more readings of the text of a PDF, the best one first. */
  pdfTexts?: readonly string[];
  /** The parts of a workbook by name (isWorkbookPart). */
  workbook?: ReadonlyMap<string, string>;
}

/**
 * Like parseBankFiles for one file, plus the files of Belgian banks. Those may hold several accounts: one statement
 * per account.
 */
export function parseBankStatements(bytes: Uint8Array, unpacked: UnpackedFile = {}): ParsedStatement[] {
  if (isPdf(bytes)) {
    const texts = (unpacked.pdfTexts ?? []).filter(isBelfiusCardStatement);
    if (texts.length === 0) throw new BankFileError('Onbekende pdf: alleen de uitgavenstaat van een kredietkaart van Belfius wordt herkend. Gebruik voor een rekening het CODA-bestand of de CSV-export van je bank.');
    let error: unknown;
    for (const text of texts) {
      try {
        return [parseBelfiusCardStatement(text)];
      } catch (e) {
        if (!(e instanceof BankFileError)) throw e;
        error ??= e;
      }
    }
    throw error;
  }
  if (isZip(bytes)) {
    const sheets = readXlsx(unpacked.workbook ?? new Map());
    const pleo = pleoSheet(sheets);
    return pleo ? parsePleoRows(pleo) : parseArgentaXlsx(sheets);
  }
  const text = decodeBankFile(bytes);
  if (isCoda(text)) return parseCoda(text);
  if (isKbcCsv(text)) return parseKbcCsv(text);
  if (isBelfiusCsv(text)) return parseBelfiusCsv(text);
  if (isPleoCsv(text)) return parsePleoCsv(text);
  return parseBankFiles([{ name: 'bestand', bytes }]);
}
