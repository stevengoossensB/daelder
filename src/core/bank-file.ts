import { BankFileError, type ParsedStatement, type ParsedTransaction, decodeBankFile, detectBankFormat } from './bank-statement';
import { parseArgentaXlsx } from './belgium/argenta-xlsx';
import { isBelfiusCardStatement, parseBelfiusCardStatement } from './belgium/belfius-card-pdf';
import { isBelfiusCsv, parseBelfiusCsv } from './belgium/belfius-csv';
import { isCoda, parseCoda } from './belgium/coda';
import { isKbcCsv, parseKbcCsv } from './belgium/kbc-csv';
import { isPleoCsv, parsePleoCsv, parsePleoRows, pleoSheet } from './belgium/pleo';
import { readXlsx } from './belgium/xlsx';
import { parseCamt053 } from './camt053';
import { parseIngCsv } from './ing-csv';

/** Parses a bank file of any supported format. Throws BankFileError; never returns half a statement. */
export function parseBankFile(bytes: Uint8Array): ParsedStatement {
  if (bytes.length === 0) throw new BankFileError('Het bestand is leeg.');
  const text = decodeBankFile(bytes);
  const statement = detectBankFormat(text) === 'camt053' ? parseCamt053(text) : parseIngCsv(text);
  return { ...statement, transactions: statement.transactions.map(withShortText) };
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
 * Like parseBankFile, plus the files of Belgian banks. Those may hold several accounts: one statement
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
  return [parseBankFile(bytes)];
}
