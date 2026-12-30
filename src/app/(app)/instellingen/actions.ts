'use server';

import { revalidatePath } from 'next/cache';
import type { ExtraLanguage } from '@/core/invoice-language';
import { type ActionResult, runAction } from '@/lib/action';
import type { RecordKind } from '@/core/record-number';
import type { VatPeriod } from '@/core/vat-period';
import { validatePartners } from '@/core/partners';
import { partnersFromRows } from '@/lib/partner-input';
import { blank, parseBic, parseCompanyIdentifiers } from '@/lib/company-input';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { type Administration, getAdministration, updateAdministration } from '@/services/administration';
import { setCarVat } from '@/services/belgium/car-vat';
import { getBookkeepingCountry } from '@/services/country';
import { type Partner, updatePartners } from '@/services/partners';
import { removeLogo, uploadLogo } from '@/services/settings';
import { type RecordNumberingState, numberExisting, setRecordNumbering } from '@/services/record-numbers';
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
  const ctx = await requireActionCtx();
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

/** What is printed on an invoice next to the company details. */
export async function saveInvoiceSettings(values: { bic: string; bankName: string; paymentLink: string; paymentQr: boolean; customerNumberOnInvoice: boolean }): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const parsed = parseBic(values.bic);
    if (!parsed.ok) throw new ServiceError('validation', parsed.error);
    await updateAdministration(ctx, { bic: parsed.bic, bankName: blank(values.bankName), paymentLink: blank(values.paymentLink), paymentQr: values.paymentQr, customerNumberOnInvoice: values.customerNumberOnInvoice });
    return undefined;
  });
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** Adds or removes one language and saves the footers that changed; what is not named stays as it is, also when another tab changed it. */
export async function saveInvoiceLanguages(change: { add?: ExtraLanguage; remove?: ExtraLanguage; footers: Partial<Record<ExtraLanguage, string>> }): Promise<ActionResult<Pick<Administration, 'invoiceLanguages' | 'invoiceFooters'>>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const { add, remove, footers } = change;
    const { invoiceLanguages: on } = await getAdministration(ctx);
    const languages = add || remove ? { invoiceLanguages: [...on, ...(add ? [add] : [])].filter((l) => l !== remove) } : {};
    const { invoiceLanguages, invoiceFooters } = await updateAdministration(ctx, { ...languages, invoiceFooters: footers });
    return { invoiceLanguages, invoiceFooters };
  });
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function saveNumbering(values: { format: string; nextValue: string; includeNextValue: boolean }): Promise<ActionResult<{ nextNumber: string }>> {
  const ctx = await requireActionCtx();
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
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    await setCarVat(ctx, { vatCodeId });
    return undefined;
  });
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function saveRecordNumbering(values: { kind: RecordKind; enabled: boolean; prefix: string; start: string }): Promise<ActionResult<RecordNumberingState>> {
  const ctx = await requireActionCtx();
  const result = await runAction(() => setRecordNumbering(ctx, values));
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function numberExistingRecords(kind: RecordKind): Promise<ActionResult<RecordNumberingState>> {
  const ctx = await requireActionCtx();
  const result = await runAction(() => numberExisting(ctx, { kind }));
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

export async function uploadLogoAction(formData: FormData): Promise<ActionResult> {
  const ctx = await requireActionCtx();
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
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    await removeLogo(ctx);
    return undefined;
  });
  if (result.ok) revalidatePath('/instellingen');
  return result;
}

export async function savePartners(rows: { id?: string; name: string; percentage: string }[]): Promise<ActionResult<Partner[]>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const partners = partnersFromRows(rows);
    const errors = validatePartners(partners);
    if (errors.length > 0) throw new ServiceError('validation', errors.join(' '));
    return (await updatePartners(ctx, { partners })).items;
  });
  // The names are also on accounts, rules and reports.
  if (result.ok) revalidatePath('/', 'layout');
  return result;
}
