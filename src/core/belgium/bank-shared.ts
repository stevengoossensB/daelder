import { BankFileError, assertBankDate, bankAmountToCents, cleanText } from '../bank-statement';
import { type Cents } from '../money';
import { findStructuredCommunications } from './identifiers';

/** Helpers shared by the parsers of Belgian bank files (docs/beslissingen-belgie.md BE19-BE22). */

/** "1.234,56", "-40,10" or "40.10" into cents. "1.234" is ambiguous and refused. */
export function belgianAmountToCents(text: string, label: string): Cents {
  const t = text.replace(/\s+/g, '').replace(/^\+/, '');
  if (/^-?\d{1,3}(\.\d{3})+,\d{1,2}$/.test(t)) return bankAmountToCents(t.replace(/\./g, ''), ',', label);
  return bankAmountToCents(t, '.,', label);
}

/** dd/mm/yyyy (or with - or .) or yyyy-mm-dd to ISO. */
export function belgianDate(text: string, label: string): string {
  const t = text.trim();
  const m = /^(\d\d)[/.-](\d\d)[/.-](\d{4})$/.exec(t);
  return assertBankDate(m ? `${m[3]}-${m[2]}-${m[1]}` : t, label);
}

function isCreditorReference(ref: string): boolean {
  const digits = [...(ref.slice(4) + ref.slice(0, 4))].map((c) => String(parseInt(c, 36))).join('');
  return BigInt(digits) % 97n === 1n;
}

/** The first valid structured communication (twelve digits) or ISO 11649 reference (RF...) in the texts. */
export function paymentReferenceIn(...texts: (string | null | undefined)[]): string | null {
  for (const text of texts) {
    if (!text) continue;
    const ogm = findStructuredCommunications(text)[0];
    if (ogm) return ogm;
    const rf = /\bRF\d{2}[A-Z0-9]{1,21}\b/i.exec(text)?.[0].toUpperCase();
    if (rf && isCreditorReference(rf)) return rf;
  }
  return null;
}

/** Joins texts, leaving out what is already in a longer one. */
export function joinTexts(...texts: (string | null | undefined)[]): string | null {
  const out: string[] = [];
  for (const t of texts.map(cleanText)) {
    if (!t || out.some((o) => o.includes(t))) continue;
    const kept = out.filter((o) => !t.includes(o));
    out.splice(0, out.length, ...kept, t);
  }
  return out.length ? out.join(' | ') : null;
}

export const readSemicolonCsv = (text: string) => readCsv(text, ';');

/**
 * Rows of a separated export. Unlike the ING reader it accepts a quote in the middle of an
 * unquoted field: Belgian banks write descriptions without quotes around them. Empty rows are left out.
 */
export function readCsv(text: string, separator: ';' | ',' | '\t'): { line: number; fields: string[] }[] {
  const rows: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    fields.push(field);
    if (fields.some((f) => f.trim() !== '')) rows.push({ line: start, fields });
    fields = [];
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const newline = c === '\n' || (c === '\r' && text[i + 1] !== '\n');
    if (newline) line++;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === separator) {
      fields.push(field);
      field = '';
    } else if (newline) {
      endRow();
      start = line;
    } else if (c !== '\r') field += c;
  }
  if (quoted) throw new BankFileError('Het bestand eindigt binnen een veld tussen aanhalingstekens.');
  endRow();
  return rows;
}

export function assertEuro(currency: string, account: string): void {
  if (currency !== 'EUR') throw new BankFileError(`Alleen rekeningen in EUR worden ondersteund (rekening ${account} staat in ${currency.slice(0, 3)}).`);
}

export const BELGIAN_EXPORT_IBAN = /^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/;
