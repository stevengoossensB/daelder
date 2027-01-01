import { normalizeVatId } from './reports';

/** VAT ids of other countries: what they look like and which country they belong to. */

export const EU_COUNTRIES: ReadonlySet<string> = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
]);

/**
 * Territories with a country code of their own that count as a member state for VAT (B244): Monaco is treated as
 * France (Wet OB 1968 art. 2a lid 1 onder c, Directive 2006/112/EC art. 7). The Isle of Man counts as the United
 * Kingdom, outside the EU, so it needs no line here.
 */
const COUNTS_AS: Readonly<Record<string, string>> = { MC: 'FR' };

/** The country a contact counts as for VAT. The address keeps its own country. */
export function countryForVat(countryCode: string | null | undefined): string | null {
  return countryCode ? (COUNTS_AS[countryCode] ?? countryCode) : null;
}

/** VAT numbers of Greece and Northern Ireland start with letters that are not their ISO country code (B136). */
export const VAT_PREFIX_COUNTRY: Record<string, string> = { EL: 'GR', XI: 'GB' };

/**
 * A Dutch btw-id has one form. Of other countries only the prefix (Greece uses EL) and the presence of digits are
 * checked. Romania also gives out numbers of two to four digits.
 */
export function isVatId(id: string): boolean {
  if (id.startsWith('NL')) return /^NL\d{9}B\d{2}$/.test(id);
  if (/^RO\d{2,10}$/.test(id)) return true;
  const country = id.slice(0, 2);
  return (EU_COUNTRIES.has(country === 'EL' ? 'GR' : country) || ['GB', 'XI', 'CH', 'NO'].includes(country)) && /^[A-Z]{2}[0-9A-Z+*]{5,13}$/.test(id) && /\d{3}/.test(id);
}

/**
 * The other member state a VAT id belongs to, for the ICP return (B234). Null for a Dutch id, one from outside the EU
 * and one that cannot be right. XI (Northern Ireland) counts for goods only, and a Greek id never starts with GR.
 */
export function otherMemberState(vatId: string | null): string | null {
  const id = normalizeVatId(vatId);
  if (!id || !isVatId(id) || id.startsWith('NL') || id.startsWith('GR')) return null;
  const country = VAT_PREFIX_COUNTRY[id.slice(0, 2)] ?? id.slice(0, 2);
  return EU_COUNTRIES.has(country) ? country : null;
}
