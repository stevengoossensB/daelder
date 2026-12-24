'use server';

import type { LegalForm } from '@/core/legal-forms';
import { type ActionResult, runAction } from '@/lib/action';
import { blank, parseCompanyIdentifiers } from '@/lib/company-input';
import { requireSessionCtx } from '@/lib/session';
import { completeOnboarding } from '@/services/administration';

export interface SetupValues {
  legalForm: string;
  name: string;
  enterpriseNumber: string;
  vatId: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  iban: string;
  email: string;
  vatPeriod: string;
  bookkeepingStartDate: string;
}

/** `step` is the step of the setup screen that holds the field that was refused. */
export type SetupResult = ActionResult & { step?: 1 | 2 | 3 };

export async function completeSetup(values: SetupValues): Promise<SetupResult> {
  const ctx = await requireSessionCtx();
  const parsed = parseCompanyIdentifiers(values);
  if (!parsed.ok) return { ok: false, error: parsed.error, step: 2 };
  const result = await runAction(async () => {
    await completeOnboarding(ctx, {
      // The service refuses a legal form that is not supported.
      legalForm: values.legalForm as LegalForm,
      name: values.name,
      addressLine1: blank(values.addressLine1),
      postalCode: blank(values.postalCode),
      city: blank(values.city),
      ...parsed.data,
      vatPeriod: values.vatPeriod === 'month' ? 'month' : 'quarter',
      bookkeepingStartDate: blank(values.bookkeepingStartDate),
    });
    return undefined;
  });
  if (result.ok || result.code !== 'validation') return result;
  const about = (field: string) => result.details?.some((d) => d.message.startsWith(`${field}:`));
  return { ...result, step: about('legalForm') ? 1 : about('bookkeepingStartDate') ? 3 : 2 };
}
