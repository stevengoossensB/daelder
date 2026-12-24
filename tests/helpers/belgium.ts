import { type LegalForm } from '../../src/core/legal-forms';
import { type VatPeriodKind } from '../../src/core/belgium/periods';
import { type BelgianExtractionAnswer } from '../../src/core/purchase';
import { BELGIAN_MOCK_ANSWER } from '../../src/lib/extraction';
import { updateAdministration } from '../../src/services/administration';
import { createContact } from '../../src/services/contacts';
import { type Ctx } from '../../src/services/context';
import { createTenant } from './db';

/**
 * A Belgian administration with the standard schema. A sole proprietorship with quarterly returns
 * unless the test asks otherwise: its chart has the private accounts.
 */
export async function createBelgianTenant(name: string, role: 'owner' | 'viewer' = 'owner', options: { legalForm?: LegalForm; vatPeriod?: VatPeriodKind } = {}) {
  return createTenant(name, role, { country: 'BE', legalForm: options.legalForm ?? 'sole_proprietorship', vatPeriod: options.vatPeriod ?? 'quarter' });
}

/** Complete seller details, needed before an invoice can be final. The numbers are invented. */
export async function completeBelgianSeller(ctx: Ctx, name = 'Frugal Test') {
  return updateAdministration(ctx, {
    name,
    legalName: `${name} Eenmanszaak`,
    addressLine1: 'Kanaalweg 1',
    postalCode: '3000',
    city: 'Leuven',
    enterpriseNumber: '0999999922',
    vatId: 'BE0999999922',
    iban: 'NL91ABNA0417164300',
    email: 'factuur@example.test',
  });
}

export async function belgianCustomer(ctx: Ctx, over: Partial<Parameters<typeof createContact>[1]> = {}) {
  return createContact(ctx, { companyName: 'Klant BV', addressLine1: 'Marktplein 2', postalCode: '9000', city: 'Gent', countryCode: 'BE', ...over });
}

/** The Belgian mock answer of the extraction with overrides (invented supplier data). */
export function belgianAnswer(overrides: Partial<BelgianExtractionAnswer> = {}): BelgianExtractionAnswer {
  return { ...structuredClone(BELGIAN_MOCK_ANSWER), ...overrides };
}
