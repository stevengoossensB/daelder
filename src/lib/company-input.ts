import { isValidEnterpriseNumber, isValidVatId, normalizeEnterpriseNumber } from '@/core/belgium/identifiers';
import { type BookkeepingCountry } from '@/core/countries';

/**
 * Cleaning and checking of the company details as typed into a form. Pure, so that the Settings
 * action, the first setup action and the setup screen in the browser apply the same rules.
 */

/** Trimmed text, or null when nothing was typed. */
export const blank = (s: string): string | null => {
  const t = s.trim();
  return t === '' ? null : t;
};

/** Like blank, without spaces and dots and in upper case (btw-id, IBAN). */
const compact = (s: string): string | null => {
  const t = s.replace(/[\s.]/g, '').toUpperCase();
  return t === '' ? null : t;
};

export interface CompanyIdentifiers {
  /** The Netherlands. */
  kvkNumber: string;
  /** Belgium. */
  enterpriseNumber?: string;
  vatId: string;
  iban: string;
  email: string;
}

export type CompanyIdentifierResult =
  | { ok: true; data: Record<'vatId' | 'iban' | 'email', string | null> & { kvkNumber?: string | null; enterpriseNumber?: string | null } }
  | { ok: false; field: keyof CompanyIdentifiers; error: string };

export function parseCompanyIdentifiers(values: CompanyIdentifiers, country: BookkeepingCountry = 'NL'): CompanyIdentifierResult {
  const fail = (field: keyof CompanyIdentifiers, error: string) => ({ ok: false as const, field, error });
  const belgian = country === 'BE';
  const typedNumber = belgian ? blank(values.enterpriseNumber ?? '') : null;
  const enterpriseNumber = typedNumber === null ? null : normalizeEnterpriseNumber(typedNumber);
  if (typedNumber !== null && (enterpriseNumber === null || !isValidEnterpriseNumber(enterpriseNumber))) {
    return fail('enterpriseNumber', 'Ongeldig ondernemingsnummer, bijvoorbeeld 0123.456.749.');
  }
  const kvkNumber = belgian ? null : blank(values.kvkNumber);
  if (kvkNumber !== null && !/^\d{8}$/.test(kvkNumber)) return fail('kvkNumber', 'Een KVK-nummer bestaat uit 8 cijfers.');
  const vatId = compact(values.vatId);
  if (belgian && vatId !== null && !isValidVatId(vatId)) return fail('vatId', 'Ongeldig btw-nummer, bijvoorbeeld BE0123456749.');
  if (vatId !== null && !/^[A-Z]{2}[0-9A-Z+*]{2,13}$/.test(vatId)) return fail('vatId', 'Ongeldig btw-id, bijvoorbeeld NL123456789B01.');
  const iban = compact(values.iban);
  if (iban !== null && !/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return fail('iban', 'Ongeldig IBAN.');
  const email = blank(values.email);
  if (email !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('email', 'Ongeldig e-mailadres.');
  return { ok: true, data: { ...(belgian ? { enterpriseNumber } : { kvkNumber }), vatId, iban, email } };
}
