import { vatIdCountry } from './belgium/identifiers';
import type { BookkeepingCountry } from './countries';
import { EU_COUNTRIES } from './eu';
import { addDays } from './sales-invoice';

/** VIES, the VAT numbers of the member states (docs/beslissingen-belgie.md BE75). The request itself is in src/lib/vies.ts. */

/** Greece is EL in VIES. XI is Northern Ireland. */
const VIES_COUNTRIES: ReadonlySet<string> = new Set([...EU_COUNTRIES.map((c) => (c === 'GR' ? 'EL' : c)), 'XI']);

export interface ViesNumber {
  countryCode: string;
  vatNumber: string;
}

/** Null when VIES does not have numbers of this country. */
export function viesNumber(vatId: string): ViesNumber | null {
  const s = vatId.replace(/[\s.]/g, '').toUpperCase();
  const countryCode = s.startsWith('GR') ? 'EL' : s.slice(0, 2);
  const vatNumber = s.slice(2);
  return VIES_COUNTRIES.has(countryCode) && /^[0-9A-Z+*]{2,13}$/.test(vatNumber) ? { countryCode, vatNumber } : null;
}

export type ViesAnswer =
  | { status: 'valid'; name: string | null; address: string | null }
  | { status: 'invalid' }
  /** Nothing is known about the number: the member state or VIES itself does not answer, or VIES cannot read the number. */
  | { status: 'unavailable'; reason: 'country' | 'service' | 'input' };

/** Some member states give no name or address; VIES then writes "---". */
const given = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l !== '').join('\n').slice(0, 500);
  return s === '' || s === '---' ? null : s;
};

/** Only an answer without any error says something about the number. */
export function readViesAnswer(body: unknown): ViesAnswer {
  const b = (body !== null && typeof body === 'object' ? body : {}) as { valid?: unknown; name?: unknown; address?: unknown; userError?: unknown; errorWrappers?: unknown };
  const wrapped = Array.isArray(b.errorWrappers) ? ((b.errorWrappers[0] as { error?: unknown } | undefined)?.error ?? 'UNKNOWN') : undefined;
  const code = wrapped ?? (b.userError === 'VALID' || b.userError === 'INVALID' ? undefined : (b.userError ?? undefined));
  if (code === undefined && b.valid === true) return { status: 'valid', name: given(b.name), address: given(b.address) };
  if (code === undefined && b.valid === false) return { status: 'invalid' };
  if (code === 'INVALID_INPUT') return { status: 'unavailable', reason: 'input' };
  return { status: 'unavailable', reason: typeof code === 'string' && code.startsWith('MS_') ? 'country' : 'service' };
}

export interface OfferedAddress {
  addressLine1: string;
  addressLine2: string;
  postalCode: string;
  city: string;
}

/** VIES gives the address as loose lines. Null when they do not end in a postal code and a city, or are too many. */
export function offeredAddress(address: string | null): OfferedAddress | null {
  const lines = address?.split('\n') ?? [];
  const last = /^(\d{3} \d{2}|(?:[A-Z]{1,2}-)?\d[\dA-Z-]{2,9}) (.*\p{L}.*)$/u.exec(lines.at(-1) ?? '');
  if (!last || lines.length < 2 || lines.length > 3) return null;
  return { addressLine1: lines[0]!, addressLine2: lines.length === 3 ? lines[1]! : '', postalCode: last[1]!, city: last[2]! };
}

/** The exemption and the reverse charge hang on the customer's number; a domestic reverse charge is no question for VIES. */
export function sellsWithoutVatToEu(country: BookkeepingCountry, buyerVatId: string | null, codes: readonly { requiresCustomerVatId: boolean }[]): boolean {
  if (!buyerVatId || !viesNumber(buyerVatId)) return false;
  return vatIdCountry(buyerVatId) !== country && codes.some((c) => c.requiresCustomerVatId);
}

/** Our own choice: the law asks for no fixed term (BE75). */
export const VAT_ID_CHECK_DAYS = 90;

export type VatIdCheckState = 'none' | 'valid' | 'invalid' | 'old';

/** `date` is the day of the check. A check of another number says nothing. */
export function vatIdCheckState(last: { vatId: string; valid: boolean; date: string } | null, vatId: string, today: string): VatIdCheckState {
  if (!last || last.vatId !== vatId) return 'none';
  if (!last.valid) return 'invalid';
  return addDays(last.date, VAT_ID_CHECK_DAYS) < today ? 'old' : 'valid';
}
