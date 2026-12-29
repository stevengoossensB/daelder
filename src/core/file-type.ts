/** Recognizes the uploads the app accepts from their first bytes, so a file name or header cannot lie. */

export type UploadType = 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'application/xml';

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

/** A UTF-8 byte order mark. Some invoice systems write one before a pdf too, and pdf readers skip it. */
const hasBom = (bytes: Uint8Array) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;

/** The file without a byte order mark in front; the same bytes when there is none. */
export const withoutBom = (bytes: Uint8Array): Uint8Array => (hasBom(bytes) ? bytes.subarray(3) : bytes);

export function detectUploadType(bytes: Uint8Array): UploadType | null {
  if (bytes.length < 12) return null;
  if (ascii(withoutBom(bytes), 0, 5) === '%PDF-') return 'application/pdf';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return 'image/png';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  // ISO base media: "ftyp" at offset 4 with a HEIF brand (HEIC photos from a phone).
  if (ascii(bytes, 4, 4) === 'ftyp' && ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(ascii(bytes, 8, 4))) return 'image/heic';
  if (looksLikeInvoiceXml(bytes)) return 'application/xml';
  return null;
}

/** An xml declaration, or the start of an invoice without one. ubl.ts decides whether it really is an e-invoice. */
function looksLikeInvoiceXml(bytes: Uint8Array): boolean {
  return /^\s*<(\?xml\s|([\w.-]+:)?(Invoice|CreditNote|StandardBusinessDocument)[\s>])/.test(ascii(withoutBom(bytes), 0, 200));
}

export const UPLOAD_EXTENSIONS: Record<UploadType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'application/xml': 'xml',
};
