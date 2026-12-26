'use server';

import { type BookkeepingCountry, isBookkeepingCountry } from '@/core/countries';
import type { LegalForm } from '@/core/legal-forms';
import { validatePartners } from '@/core/partners';
import type { VatPeriod } from '@/core/vat-period';
import { type ActionResult, runAction } from '@/lib/action';
import { blank, parseCompanyIdentifiers } from '@/lib/company-input';
import { partnersFromRows } from '@/lib/partner-input';
import { requireActionCtx } from '@/lib/session';
import { completeOnboarding } from '@/services/administration';
import { getVatPeriod } from '@/services/vat-period';

export interface SetupValues {
  /** Whose bookkeeping and VAT rules apply: NL or BE. */
  country: BookkeepingCountry;
  legalForm: string;
  vatPeriod: VatPeriod;
  name: string;
  kvkNumber: string;
  /** Belgium only. */
  enterpriseNumber: string;
  vatId: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  iban: string;
  email: string;
  bookkeepingStartDate: string;
  /** Only sent along for a vof or maatschap. */
  partners: { name: string; percentage: string }[];
}

/** `step` is the step of the setup screen that holds the field that was refused. */
export type SetupResult = ActionResult & { step?: 1 | 2 | 3 };

export async function completeSetup(values: SetupValues): Promise<SetupResult> {
  const ctx = await requireActionCtx();
  if (!isBookkeepingCountry(values.country)) return { ok: false, error: 'Kies Nederland of België.', step: 1 };
  // Without VAT returns the btw-id is not asked; leaving it out keeps a stored one.
  const withoutVat = values.vatPeriod === 'none';
  const parsed = parseCompanyIdentifiers(withoutVat ? { ...values, vatId: '' } : values, values.country);
  if (!parsed.ok) return { ok: false, error: parsed.error, step: 2 };
  const { vatId, ...identifiers } = parsed.data;
  const partners = values.legalForm === 'partnership' ? partnersFromRows(values.partners) : undefined;
  const partnerErrors = partners ? validatePartners(partners) : [];
  if (partnerErrors.length > 0) return { ok: false, error: partnerErrors.join(' '), step: 2 };
  const changesVatPeriod = values.vatPeriod !== (await getVatPeriod(ctx));
  const result = await runAction(async () => {
    await completeOnboarding(ctx, {
      country: values.country,
      // The service refuses a legal form that is not supported.
      legalForm: values.legalForm as LegalForm,
      name: values.name,
      addressLine1: blank(values.addressLine1),
      postalCode: blank(values.postalCode),
      city: blank(values.city),
      ...identifiers,
      ...(withoutVat ? {} : { vatId }),
      vatPeriod: values.vatPeriod,
      ...(partners ? { partners } : {}),
      bookkeepingStartDate: blank(values.bookkeepingStartDate),
    });
    return undefined;
  });
  if (result.ok || result.code !== 'validation') return result;
  const about = (field: string) => result.details?.some((d) => d.message.startsWith(`${field}:`));
  // A refused change of the choice for VAT returns has no field in its details.
  const aboutVatPeriod = about('vatPeriod') || (changesVatPeriod && !result.details?.length);
  return { ...result, step: about('legalForm') || about('country') || aboutVatPeriod ? 1 : about('bookkeepingStartDate') ? 3 : 2 };
}
