'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { blank, parseCompanyIdentifiers } from '@/lib/company-input';
import { requireActionCtx } from '@/lib/session';
import { updateAdministration } from '@/services/administration';
import { ServiceError } from '@/services/context';
import { getBookkeepingCountry } from '@/services/country';

export interface SellerDetailsValues {
  /** The Netherlands. */
  kvkNumber: string;
  /** Belgium. */
  enterpriseNumber: string;
  vatId: string;
  addressLine1: string;
  postalCode: string;
  city: string;
  iban: string;
  email: string;
}

/** Saves the company details an invoice needs; `withVat` false leaves a stored btw-id as it is. */
export async function saveSellerDetails(values: SellerDetailsValues, withVat: boolean): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const parsed = parseCompanyIdentifiers(withVat ? values : { ...values, vatId: '' }, await getBookkeepingCountry(ctx));
    if (!parsed.ok) throw new ServiceError('validation', parsed.error);
    const { vatId, ...identifiers } = parsed.data;
    await updateAdministration(ctx, {
      addressLine1: blank(values.addressLine1),
      postalCode: blank(values.postalCode),
      city: blank(values.city),
      ...identifiers,
      ...(withVat ? { vatId } : {}),
    });
    return undefined;
  });
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}
