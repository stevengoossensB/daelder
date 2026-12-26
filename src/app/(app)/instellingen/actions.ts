'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import type { VatPeriod } from '@/core/vat-period';
import { blank, parseCompanyIdentifiers } from '@/lib/company-input';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { updateAdministration } from '@/services/administration';
import { setCarVat } from '@/services/belgium/car-vat';
import { getBookkeepingCountry } from '@/services/country';
import { removeLogo, uploadLogo } from '@/services/settings';
import { setInvoiceNumbering } from '@/services/sales-invoices';

export interface CompanyValues {
  name: string;
  legalName: string;
  addressLine1: string;
  addressLine2: string;
  postalCode: string;
  city: string;
  countryCode: string;
  kvkNumber: string;
  /** Belgian administration only. */
  enterpriseNumber: string;
  vatId: string;
  iban: string;
  email: string;
  phone: string;
  defaultPaymentTermDays: string;
  invoiceFooter: string;
  bookkeepingStartDate: string;
  /** Only sent when the user changed it. */
  vatPeriod?: VatPeriod;
}

export async function saveCompany(values: CompanyValues): Promise<ActionResult> {
  const ctx = await requireSessionCtx();
  const result = await runAction(async () => {
    const bookkeepingCountry = await getBookkeepingCountry(ctx);
    const parsed = parseCompanyIdentifiers(values, bookkeepingCountry);
    if (!parsed.ok) throw new ServiceError('validation', parsed.error);
    const term = Number(values.defaultPaymentTermDays);
    if (!Number.isInteger(term) || term < 0 || term > 365) throw new ServiceError('validation', 'De betaaltermijn is een aantal dagen tussen 0 en 365.');
    const country = values.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw new ServiceError('validation', 'Het land is een code van 2 letters, bijvoorbeeld NL.');
    await updateAdministration(ctx, {
      name: values.name,
      legalName: blank(values.legalName),
      addressLine1: blank(values.addressLine1),
      addressLine2: blank(values.addressLine2),
      postalCode: blank(values.postalCode),
      city: blank(values.city),
      countryCode: country,
      ...parsed.data,
      phone: blank(values.phone),
      defaultPaymentTermDays: term,
      invoiceFooter: blank(values.invoiceFooter),
      bookkeepingStartDate: blank(values.bookkeepingStartDate),
      ...(values.vatPeriod ? { vatPeriod: values.vatPeriod } : {}),
    });
    return undefined;
  });
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function saveNumbering(values: { format: string; nextValue: string; includeNextValue: boolean }): Promise<ActionResult<{ nextNumber: string }>> {
  const ctx = await requireSessionCtx();
  const result = await runAction(async () => {
    const input: { format: string; nextValue?: number } = { format: values.format.trim() };
    if (values.includeNextValue) {
      const n = Number(values.nextValue);
      if (!Number.isInteger(n) || n < 1) throw new ServiceError('validation', 'Het eerstvolgende nummer is een geheel getal vanaf 1.');
      input.nextValue = n;
    }
    const r = await setInvoiceNumbering(ctx, input);
    return { nextNumber: r.nextNumber };
  });
  if (result.ok) revalidatePath('/instellingen');
  return result;
}

export async function saveCarVat(vatCodeId: string): Promise<ActionResult> {
  const ctx = await requireSessionCtx();
  const result = await runAction(async () => {
    await setCarVat(ctx, { vatCodeId });
    return undefined;
  });
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function uploadLogoAction(formData: FormData): Promise<ActionResult> {
  const ctx = await requireSessionCtx();
  const file = formData.get('logo');
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: 'Kies eerst een bestand.' };
  const result = await runAction(async () => {
    await uploadLogo(ctx, { filename: file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
    return undefined;
  });
  if (result.ok) revalidatePath('/instellingen');
  return result;
}

export async function removeLogoAction(): Promise<ActionResult> {
  const ctx = await requireSessionCtx();
  const result = await runAction(async () => {
    await removeLogo(ctx);
    return undefined;
  });
  if (result.ok) revalidatePath('/instellingen');
  return result;
}
