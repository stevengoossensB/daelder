'use server';

import { type BookkeepingCountry, isBookkeepingCountry } from '@/core/countries';
import type { LegalForm } from '@/core/legal-forms';
import { type ActionResult, runAction } from '@/lib/action';
import { blank, parseCompanyIdentifiers } from '@/lib/company-input';
import { requireSessionCtx } from '@/lib/session';
import { completeOnboarding } from '@/services/administration';

export interface SetupValues {
  /** Whose bookkeeping and VAT rules apply: NL or BE. */
  country: BookkeepingCountry;
  legalForm: string;
  name: string;
  kvkNumber: string;
  /** Belgium only, like vatPeriod. */
  enterpriseNumber: string;
  vatPeriod: string;
  vatId: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  iban: string;
  email: string;
  bookkeepingStartDate: string;
}

/** `step` is the step of the setup screen that holds the field that was refused. */
export type SetupResult = ActionResult & { step?: 1 | 2 | 3 };

export async function completeSetup(values: SetupValues): Promise<SetupResult> {
  const ctx = await requireSessionCtx();
  if (!isBookkeepingCountry(values.country)) return { ok: false, error: 'Kies Nederland of België.', step: 1 };
  const parsed = parseCompanyIdentifiers(values, values.country);
  if (!parsed.ok) return { ok: false, error: parsed.error, step: 2 };
  const result = await runAction(async () => {
    await completeOnboarding(ctx, {
      country: values.country,
      // The service refuses a legal form that is not supported.
      legalForm: values.legalForm as LegalForm,
      name: values.name,
      addressLine1: blank(values.addressLine1),
      postalCode: blank(values.postalCode),
      city: blank(values.city),
      ...parsed.data,
      ...(values.country === 'BE' ? { vatPeriod: values.vatPeriod === 'month' ? ('month' as const) : ('quarter' as const) } : {}),
      bookkeepingStartDate: blank(values.bookkeepingStartDate),
    });
    return undefined;
  });
  if (result.ok || result.code !== 'validation') return result;
  const about = (field: string) => result.details?.some((d) => d.message.startsWith(`${field}:`));
  return { ...result, step: about('legalForm') || about('country') ? 1 : about('bookkeepingStartDate') ? 3 : 2 };
}
