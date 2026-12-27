/** Belgian identifiers: the enterprise number, the VAT number and the structured communication (BE9). */

import { EU_COUNTRIES } from '../eu';

export function isEuCountry(code: string | null | undefined): boolean {
  return (EU_COUNTRIES as readonly string[]).includes(code ?? '');
}

/**
 * "BE 0123.456.749", "0123.456.749" or "123456749" as ten digits. Only the shape is changed here;
 * null when it cannot be an enterprise number.
 */
export function normalizeEnterpriseNumber(input: string): string | null {
  const digits = input.replace(/[\s./-]/g, '').toUpperCase().replace(/^BE/, '');
  if (!/^\d{9,10}$/.test(digits)) return null;
  return digits.padStart(10, '0');
}

/** Ten digits starting with 0 or 1; the last two are 97 minus the first eight modulo 97. */
export function isValidEnterpriseNumber(digits: string): boolean {
  if (!/^[01]\d{9}$/.test(digits)) return false;
  return 97 - (Number(digits.slice(0, 8)) % 97) === Number(digits.slice(8));
}

/** 0123456749 -> 0123.456.749 */
export function formatEnterpriseNumber(digits: string | null): string | null {
  return digits && /^\d{10}$/.test(digits) ? `${digits.slice(0, 4)}.${digits.slice(4, 7)}.${digits.slice(7)}` : digits;
}

/** A VAT number without separators. A Belgian one must be `BE` with a valid enterprise number. */
export function isValidVatId(vatId: string): boolean {
  if (!/^[A-Z]{2}[0-9A-Z+*]{2,13}$/.test(vatId)) return false;
  return !vatId.startsWith('BE') || isValidEnterpriseNumber(vatId.slice(2));
}

/** The country prefix of a VAT number as ISO code; Greece uses EL. */
export function vatIdCountry(vatId: string): string {
  const prefix = vatId.slice(0, 2);
  return prefix === 'EL' ? 'GR' : prefix;
}

/**
 * The structured communication for an invoice number: its digits, padded to ten, with two check digits.
 * Null when the number has no digits or more than ten.
 */
export function structuredCommunication(invoiceNumber: string): string | null {
  const digits = invoiceNumber.replace(/\D/g, '');
  if (digits.length === 0 || digits.length > 10) return null;
  const base = digits.padStart(10, '0');
  const check = Number(BigInt(base) % 97n) || 97;
  const all = `${base}${String(check).padStart(2, '0')}`;
  return `+++${all.slice(0, 3)}/${all.slice(3, 7)}/${all.slice(7)}+++`;
}

/** The twelve digits of every valid structured communication in a text, with or without its marks. */
export function findStructuredCommunications(text: string): string[] {
  const found = [...text.matchAll(/(?<![\d/])(?:[+*]{3}\s*)?(\d{3})\s?\/?\s?(\d{4})\s?\/?\s?(\d{5})(?:\s*[+*]{3})?(?![\d/])/g)].map((m) => `${m[1]}${m[2]}${m[3]}`);
  return found.filter((d) => (Number(d.slice(0, 10)) % 97 || 97) === Number(d.slice(10)));
}

/**
 * The valid enterprise numbers in a text. Ten loose digits can be a phone number, so the number must start with BE,
 * be written as 0123.456.749, or follow a word such as "btw" or "RPR".
 */
export function findEnterpriseNumbers(text: string): string[] {
  const re = /(?<![A-Z0-9])(?:(BE)[ .:-]{0,2}|((?:btw|tva|vat|kbo|bce|rpr|rpm|ondernemings(?:nummer|nr))[^\d\n]{0,20}))?([01]?\d{3}([ .]?)\d{3}[ .]?\d{3})(?![\d]|[.,]\d)/gi;
  const found = [...text.matchAll(re)].flatMap((m) => {
    if (!m[1] && !m[2] && !/^[01]\d{3}\.\d{3}\.\d{3}$/.test(m[3]!)) return [];
    const digits = normalizeEnterpriseNumber(m[3]!);
    return digits && isValidEnterpriseNumber(digits) ? [digits] : [];
  });
  return [...new Set(found)];
}
