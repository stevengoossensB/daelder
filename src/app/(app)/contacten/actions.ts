'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { InvoiceLanguage } from '@/core/invoice-language';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { createContact, updateContact } from '@/services/contacts';
import { type VatIdStatus, checkContactVatId } from '@/services/vat-id-checks';
import { getVatPeriod } from '@/services/vat-period';

export interface ContactValues {
  companyName: string;
  isCustomer: boolean;
  isSupplier: boolean;
  attention: string;
  addressLine1: string;
  addressLine2: string;
  postalCode: string;
  city: string;
  countryCode: string;
  email: string;
  phone: string;
  kvkNumber: string;
  enterpriseNumber: string;
  vatId: string;
  paymentTermDays: string;
  defaultSalesVatCodeId: string;
  externalRef: string;
  customerNumber: string;
  language: InvoiceLanguage;
}

function toInput(v: ContactValues, withVat: boolean) {
  const days = v.paymentTermDays.trim();
  return {
    companyName: v.companyName,
    isCustomer: v.isCustomer,
    isSupplier: v.isSupplier,
    attention: v.attention,
    addressLine1: v.addressLine1,
    addressLine2: v.addressLine2,
    postalCode: v.postalCode,
    city: v.city,
    countryCode: v.countryCode.trim().toUpperCase(),
    email: v.email.trim(),
    phone: v.phone,
    kvkNumber: v.kvkNumber.trim(),
    enterpriseNumber: v.enterpriseNumber.trim(),
    vatId: v.vatId,
    paymentTermDays: days === '' ? null : Number(days),
    // Without VAT returns a stored code stays as it is.
    ...(withVat ? { defaultSalesVatCodeId: v.defaultSalesVatCodeId === '' ? null : v.defaultSalesVatCodeId } : {}),
    externalRef: v.externalRef,
    customerNumber: v.customerNumber,
    language: v.language,
  };
}

export async function saveContact(id: string | null, values: ContactValues, archived?: boolean): Promise<ActionResult<{ id: string; customerNumber: string | null; vatId: string | null }>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const input = toInput(values, (await getVatPeriod(ctx)) !== 'none');
    const c = id ? await updateContact(ctx, { id, ...input, ...(archived === undefined ? {} : { archived }) }) : await createContact(ctx, input);
    return { id: c.id, customerNumber: c.customerNumber, vatId: c.vatId };
  });
  if (result.ok) {
    revalidatePath('/contacten');
    if (!id) redirect('/contacten');
  }
  return result;
}

export async function setContactArchived(id: string, archived: boolean): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    await updateContact(ctx, { id, archived });
    return undefined;
  });
  if (result.ok) revalidatePath('/contacten');
  return result;
}

export async function checkVatId(contactId: string): Promise<ActionResult<VatIdStatus>> {
  const ctx = await requireActionCtx();
  return runAction(() => checkContactVatId(ctx, { contactId }));
}
