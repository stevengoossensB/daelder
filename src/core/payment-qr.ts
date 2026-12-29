import { EU_COUNTRIES } from './purchase';
import { isValidIban } from './xaf';

/** The last amount the standard allows, EUR 999,999,999.99. */
const MAX_CENTS = 99_999_999_999;
const MAX_BYTES = 331;

/** Outside the EEA the standard also asks for the BIC. */
const inEea = (iban: string) => EU_COUNTRIES.has(iban.slice(0, 2)) || ['IS', 'LI', 'NO'].includes(iban.slice(0, 2));

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The text of a SEPA QR code for a bank transfer (EPC069-12 v3.1, B193), or null when the standard has no room for
 * these details. A name or description that is too long is never cut: the customer would pay with other details than
 * the invoice shows.
 */
export function paymentQrText(p: { name: string; iban: string | null; amountCents: number; description: string; /** `+++123/4567/89002+++`, instead of a description (BE63). */ belgianCommunication?: string }): string | null {
  const name = oneLine(p.name);
  const description = oneLine(p.description);
  const iban = (p.iban ?? '').replace(/\s/g, '').toUpperCase();
  if (!isValidIban(iban) || !inEea(iban)) return null;
  if (!Number.isSafeInteger(p.amountCents) || p.amountCents < 1 || p.amountCents > MAX_CENTS) return null;
  if (name === '' || [...name].length > 70 || [...description].length > 140) return null;
  const cents = String(p.amountCents).padStart(3, '0');
  const text = [
    'BCD',
    '002',
    '1', // UTF-8
    'SCT',
    '', // BIC, not needed within the EEA
    name,
    iban,
    `EUR${cents.slice(0, -2)}.${cents.slice(-2)}`,
    '', // Purpose
    p.belgianCommunication ?? '', // Structured reference; only this or the description may be filled in
    p.belgianCommunication ? '' : description,
  ].join('\n');
  // The last element that is filled in is not followed by a separator.
  const trimmed = text.trimEnd();
  return new TextEncoder().encode(trimmed).length <= MAX_BYTES ? trimmed : null;
}
