import { BankFileError, type ParsedStatement, decodeBankFile, detectBankFormat } from './bank-statement';
import { parseArgentaXlsx } from './belgium/argenta-xlsx';
import { isBelfiusCardStatement, parseBelfiusCardStatement } from './belgium/belfius-card-pdf';
import { isBelfiusCsv, parseBelfiusCsv } from './belgium/belfius-csv';
import { isCoda, parseCoda } from './belgium/coda';
import { isKbcCsv, parseKbcCsv } from './belgium/kbc-csv';
import { parseCamt053 } from './camt053';
import { parseIngCsv } from './ing-csv';

/** Parses a bank file of any supported format. Throws BankFileError; never returns half a statement. */
export function parseBankFile(bytes: Uint8Array): ParsedStatement {
  if (bytes.length === 0) throw new BankFileError('Het bestand is leeg.');
  const text = decodeBankFile(bytes);
  return detectBankFormat(text) === 'camt053' ? parseCamt053(text) : parseIngCsv(text);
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
  if (isZip(bytes)) return parseArgentaXlsx(unpacked.workbook ?? new Map());
  const text = decodeBankFile(bytes);
  if (isCoda(text)) return parseCoda(text);
  if (isKbcCsv(text)) return parseKbcCsv(text);
  if (isBelfiusCsv(text)) return parseBelfiusCsv(text);
  return [parseBankFile(bytes)];
}
