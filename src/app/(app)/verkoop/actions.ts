'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import type { InvoiceLanguage } from '@/core/invoice-language';
import { parseEuro } from '@/core/money';
import { parseQuantityMilli } from '@/core/sales-invoice';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { vatIdQuestion } from '@/services/vat-id-checks';
import { DirectReceiptError, createCreditNoteDraft, createSalesInvoiceDraft, deleteSalesInvoiceDraft, finalizeSalesInvoice, keepSalesInvoicePdf, updateSalesInvoiceDraft } from '@/services/sales-invoices';
import { getVatPeriod } from '@/services/vat-period';

export interface LineValues {
  productId: string;
  description: string;
  quantity: string;
  price: string;
  vatCodeId: string;
  revenueAccountId: string;
}

export interface DraftValues {
  invoiceDate: string;
  deliveryDate: string;
  reference: string;
  notes: string;
  language: InvoiceLanguage;
  /** Not sent for a credit note, which has none. Empty removes the pasted link. */
  paymentLink?: string;
  lines: LineValues[];
}

function toLines(lines: LineValues[], withVat: boolean) {
  return lines.map((l, i) => {
    const n = i + 1;
    let quantityMilli: number;
    let unitPriceCents: number;
    try {
      quantityMilli = parseQuantityMilli(l.quantity);
    } catch {
      throw new ServiceError('validation', `Regel ${n}: geen geldig aantal.`);
    }
    try {
      unitPriceCents = parseEuro(l.price);
    } catch {
      throw new ServiceError('validation', `Regel ${n}: geen geldige prijs, bijvoorbeeld 100,00.`);
    }
    if (withVat && !l.vatCodeId) throw new ServiceError('validation', `Regel ${n}: kies een btw-code.`);
    if (!l.revenueAccountId) throw new ServiceError('validation', `Regel ${n}: kies een omzetrekening.`);
    return {
      productId: l.productId || null,
      description: l.description,
      quantityMilli,
      unitPriceCents,
      // Without VAT returns the service sets the code without VAT.
      ...(withVat ? { vatCodeId: l.vatCodeId } : {}),
      revenueAccountId: l.revenueAccountId,
    };
  });
}

export async function createDraft(values: { contactId: string; invoiceDate: string }): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    if (!values.contactId) throw new ServiceError('validation', 'Kies een klant.');
    const inv = await createSalesInvoiceDraft(ctx, { contactId: values.contactId, ...(values.invoiceDate ? { invoiceDate: values.invoiceDate } : {}) });
    return { id: inv.id };
  });
  if (result.ok) {
    revalidatePath('/verkoop');
    redirect(`/verkoop/${result.data.id}`);
  }
  return result;
}

/** `version` is the version of the draft the form was filled from; the result carries the new one. */
export async function saveDraft(id: string, v: DraftValues, version: string): Promise<ActionResult<{ version: string }>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    if (!v.invoiceDate) throw new ServiceError('validation', 'Vul de factuurdatum in.');
    const inv = await updateSalesInvoiceDraft(ctx, {
      id,
      expectedVersion: version,
      invoiceDate: v.invoiceDate,
      deliveryDate: v.deliveryDate === '' ? null : v.deliveryDate,
      reference: v.reference,
      notes: v.notes,
      language: v.language,
      paymentLink: v.paymentLink,
      lines: toLines(v.lines, (await getVatPeriod(ctx)) !== 'none'),
    });
    return { version: inv.version };
  });
  if (result.ok) revalidatePath(`/verkoop/${id}`);
  return result;
}

export async function deleteDraft(id: string): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    await deleteSalesInvoiceDraft(ctx, { id });
    return undefined;
  });
  if (result.ok) {
    revalidatePath('/verkoop');
    redirect('/verkoop');
  }
  return result;
}

/**
 * Saves the draft first, then finalizes it. A refusal leaves the saved draft in place. `directReceipt` is
 * the question before a receipt counts twice; `confirmDirectReceipt` answers it with yes. `confirmedVatDate` is
 * the VAT date that followed from what the screen showed. When the invoice corrects a closed VAT return, the result
 * names the quarter in `vatCorrection` until that is confirmed with the option of the same name. Both can be needed. `vatIdQuestion` is what VIES says
 * about the customer's VAT number, when that needs an answer; `confirmVatId` goes on.
 */
export async function saveAndFinalize(id: string, v: DraftValues, version: string, { confirmDirectReceipt, confirmedVatDate, vatCorrection, confirmVatId }: { confirmDirectReceipt?: boolean; confirmedVatDate?: string; vatCorrection?: boolean; confirmVatId?: boolean } = {}): Promise<ActionResult & { savedVersion?: string; directReceipt?: boolean; vatIdQuestion?: string }> {
  const saved = await saveDraft(id, v, version);
  if (!saved.ok) return saved;
  const ctx = await requireActionCtx();
  if (!confirmVatId) {
    const asked = await runAction(() => vatIdQuestion(ctx, { invoiceId: id }));
    if (!asked.ok) return { ...asked, savedVersion: saved.data.version };
    if (asked.data) return { ok: false, error: asked.data, savedVersion: saved.data.version, vatIdQuestion: asked.data };
  }
  let directReceipt = false;
  const result = await runAction(async () => {
    try {
      await finalizeSalesInvoice(ctx, { id, expectedVersion: saved.data.version, confirmDirectReceipt, confirmedVatDate, vatCorrection });
    } catch (e) {
      directReceipt = e instanceof DirectReceiptError;
      throw e;
    }
    return undefined;
  });
  if (result.ok) {
    // After the answer, so nobody waits for it. When it fails, the export of documents makes it later.
    after(() => keepSalesInvoicePdf(ctx, id));
    revalidatePath('/verkoop');
    revalidatePath(`/verkoop/${id}`);
  }
  return { ...result, savedVersion: saved.data.version, directReceipt };
}

export async function createCreditNote(invoiceId: string): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const c = await createCreditNoteDraft(ctx, { invoiceId });
    return { id: c.id };
  });
  if (result.ok) {
    revalidatePath('/verkoop');
    redirect(`/verkoop/${result.data.id}`);
  }
  return result;
}
