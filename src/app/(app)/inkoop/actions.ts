'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { formatEuro, parseEuro } from '@/core/money';
import { MAX_DOCUMENT_LINE_COUNT } from '@/core/postings';
import { type ActionResult, type ErrorDetail, runAction } from '@/lib/action';
import { parseFxRateE6 } from '@/lib/fx-rate';
import { requireActionCtx } from '@/lib/session';
import { type BatchResult, readPurchaseBatch } from '@/services/belgium/purchase-batch';
import { type Ctx, ServiceError } from '@/services/context';
import {
  DuplicatePurchaseError,
  type PurchaseDocument,
  bookPurchaseDocument,
  deletePurchaseDocumentDraft,
  extractPurchaseDocument,
  getPurchaseDocument,
  registerPrivatePayment,
  reversePrivatePayment,
  reversePurchaseDocument,
  updatePurchaseDocumentDraft,
  uploadPurchaseDocument,
} from '@/services/purchases';
import { MAX_UPLOAD_BYTES } from '@/services/upload-limit';
import type { QuarterRef } from '@/services/vat-corrections';
import { getVatPeriod } from '@/services/vat-period';

export interface PurchaseLineValues {
  description: string;
  ledgerAccountId: string;
  vatCodeId: string;
  /** Excl. VAT (including VAT without VAT returns), in the document currency. */
  amount: string;
  /** VAT as stated on the document in euro; empty computes it. */
  vat: string;
  /** For how many lines of the supplier's document this line stands (B243). */
  documentLineCount: string;
}

export interface PurchaseDraftValues {
  contactId: string;
  newSupplier: { companyName: string; vatId: string; kvkNumber: string; enterpriseNumber: string; countryCode: string } | null;
  invoiceNumber: string;
  invoiceDate: string;
  deliveryDate: string;
  dueDate: string;
  description: string;
  currency: string;
  fxRate: string;
  lines: PurchaseLineValues[];
}

/** What a save leaves behind that the form must know: the contact that is now linked. */
export interface SavedInfo {
  contactId: string | null;
  contactName: string | null;
}

export type SaveResult = { ok: true; data: SavedInfo } | { ok: false; error: string; details?: ErrorDetail[]; saved?: SavedInfo; duplicates?: PurchaseDocument['warnings']; vatCorrection?: QuarterRef };

/** What became of one file: a new draft, or the document it already was. */
export interface UploadedDocument {
  id: string;
  duplicate: boolean;
}

async function store(ctx: Ctx, formData: FormData, extract: true | 'free' = true): Promise<ActionResult<UploadedDocument>> {
  const result = await runAction(async () => {
    const file = formData.get('file');
    if (!(file instanceof File) || file.size === 0) throw new ServiceError('validation', 'Kies een bestand om te uploaden.');
    if (file.size > MAX_UPLOAD_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
    const doc = await uploadPurchaseDocument(ctx, { filename: file.name || 'bon', bytes: new Uint8Array(await file.arrayBuffer()), extract });
    return { id: doc.id, duplicate: doc.duplicate };
  });
  if (result.ok) revalidatePath('/inkoop');
  return result;
}

/** One file of several: stays on the page, which shows the result of every file. */
export async function uploadDocumentOfMany(formData: FormData, readLater = false): Promise<ActionResult<UploadedDocument>> {
  return store(await requireActionCtx(), formData, readLater ? 'free' : true);
}

/** Some of the documents that wait, within what is left of the limit (BE83). The page goes on until it is done. */
export async function readBatch(limit: { maxUsdCents?: number; maxDocuments?: number }, skip: string[]): Promise<ActionResult<BatchResult>> {
  const ctx = await requireActionCtx();
  const result = await runAction(() => readPurchaseBatch(ctx, { ...limit, skip }));
  if (result.ok) revalidatePath('/inkoop');
  return result;
}

/** One file: opens its draft. */
export async function uploadDocument(formData: FormData): Promise<ActionResult<UploadedDocument>> {
  const result = await store(await requireActionCtx(), formData);
  if (result.ok) redirect(`/inkoop/${result.data.id}`);
  return result;
}

function toUpdate(id: string, v: PurchaseDraftValues, withVat: boolean) {
  const foreign = v.currency !== 'EUR';
  if (!/^[A-Z]{3}$/.test(v.currency)) throw new ServiceError('validation', 'De valuta is een code van drie letters, bijvoorbeeld EUR of USD.');
  let fxRateE6: number | null = null;
  if (foreign && v.fxRate.trim() !== '') {
    fxRateE6 = parseFxRateE6(v.fxRate);
    if (fxRateE6 === null) throw new ServiceError('validation', 'Geen geldige koers, bijvoorbeeld 1,0850.');
  }
  const lines = v.lines.map((l, i) => {
    const n = i + 1;
    if (!l.ledgerAccountId) throw new ServiceError('validation', `Regel ${n}: kies een kostenrekening.`);
    if (withVat && !l.vatCodeId) throw new ServiceError('validation', `Regel ${n}: kies een btw-code.`);
    let amount: number;
    try {
      amount = parseEuro(l.amount);
    } catch {
      throw new ServiceError('validation', `Regel ${n}: geen geldig bedrag, bijvoorbeeld 100,00.`);
    }
    let vatCents: number | null = null;
    if (l.vat.trim() !== '') {
      try {
        vatCents = parseEuro(l.vat);
      } catch {
        throw new ServiceError('validation', `Regel ${n}: geen geldig btw-bedrag, bijvoorbeeld 21,00.`);
      }
    }
    const documentLineCount = /^\d+$/.test(l.documentLineCount.trim()) ? Number(l.documentLineCount) : 0;
    if (withVat && (documentLineCount < 1 || documentLineCount > MAX_DOCUMENT_LINE_COUNT)) {
      throw new ServiceError('validation', `Regel ${n}: vul in hoeveel regels van het stuk erbij horen, van 1 tot en met ${MAX_DOCUMENT_LINE_COUNT}.`);
    }
    return {
      description: l.description,
      ledgerAccountId: l.ledgerAccountId,
      // Without VAT returns the service sets the code without VAT.
      ...(withVat ? { vatCodeId: l.vatCodeId, vatCents, documentLineCount } : {}),
      ...(foreign ? { foreignAmountCents: amount } : { amountCents: amount }),
    };
  });
  const s = v.newSupplier;
  return {
    id,
    ...(s
      ? { newSupplier: { companyName: s.companyName, vatId: s.vatId, kvkNumber: s.kvkNumber, enterpriseNumber: s.enterpriseNumber, countryCode: s.countryCode.toUpperCase() || undefined } }
      : { contactId: v.contactId || null }),
    invoiceNumber: v.invoiceNumber,
    invoiceDate: v.invoiceDate === '' ? null : v.invoiceDate,
    deliveryDate: v.deliveryDate === '' ? null : v.deliveryDate,
    dueDate: v.dueDate === '' ? null : v.dueDate,
    description: v.description,
    currency: v.currency,
    fxRateE6,
    lines,
  };
}

export async function saveDraft(id: string, v: PurchaseDraftValues): Promise<SaveResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const doc = await updatePurchaseDocumentDraft(ctx, toUpdate(id, v, (await getVatPeriod(ctx)) !== 'none'));
    return { contactId: doc.contactId, contactName: doc.contactName };
  });
  if (result.ok) revalidatePath(`/inkoop/${id}`);
  return result;
}

/**
 * Links an existing supplier to the draft. When the supplier has a remembered category, the server
 * proposes the lines again; those come back so the form can show them (null: lines unchanged).
 */
export async function chooseSupplier(id: string, contactId: string): Promise<ActionResult<{ lines: PurchaseLineValues[] | null }>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const before = await getPurchaseDocument(ctx, id);
    const after = await updatePurchaseDocumentDraft(ctx, { id, contactId: contactId || null });
    const key = (d: typeof before) => JSON.stringify(d.lines.map((l) => [l.ledgerAccountId, l.vatCodeId, l.amountCents, l.vatCents, l.foreignAmountCents, l.documentLineCount]));
    if (key(before) === key(after)) return { lines: null };
    const plain = (cents: number | null) => (cents === null ? '' : formatEuro(cents).replace('EUR ', ''));
    return {
      lines: after.lines.map((l) => ({
        description: l.description,
        ledgerAccountId: l.ledgerAccountId,
        vatCodeId: l.vatCodeId,
        amount: plain(after.currency === 'EUR' ? l.amountCents : (l.foreignAmountCents ?? l.amountCents)),
        vat: plain(l.vatCents),
        documentLineCount: String(l.documentLineCount),
      })),
    };
  });
  if (result.ok) revalidatePath(`/inkoop/${id}`);
  return result;
}

/**
 * Saves the draft first, then books it. A refusal leaves the saved draft in place. When the invoice
 * number or the payment is already booked, `duplicates` names them and booking needs confirmDuplicate. When it corrects
 * a closed VAT return, `vatCorrection` names the quarter and booking needs that confirmation. Both can be needed.
 */
export async function saveAndBook(id: string, v: PurchaseDraftValues, confirmed: { confirmDuplicate?: boolean; vatCorrection?: boolean } = {}): Promise<SaveResult> {
  const saved = await saveDraft(id, v);
  if (!saved.ok) return saved;
  const ctx = await requireActionCtx();
  let duplicates: PurchaseDocument['warnings'] | undefined;
  const result = await runAction(async () => {
    await bookPurchaseDocument(ctx, { id, ...confirmed }).catch((e: unknown) => {
      if (e instanceof DuplicatePurchaseError) duplicates = e.duplicates;
      throw e;
    });
    return saved.data;
  });
  if (result.ok) {
    revalidatePath('/inkoop');
    revalidatePath(`/inkoop/${id}`);
    return result;
  }
  return { ...result, saved: saved.data, duplicates };
}

export async function deleteDraft(id: string): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    await deletePurchaseDocumentDraft(ctx, { id });
    return undefined;
  });
  if (result.ok) {
    revalidatePath('/inkoop');
    redirect('/inkoop');
  }
  return result;
}

export async function retryExtraction(id: string): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    await extractPurchaseDocument(ctx, { id });
    return undefined;
  });
  if (result.ok) revalidatePath(`/inkoop/${id}`);
  return result;
}

/** Who paid in advance, in a stichting or vereniging: an existing contact or the name of a new one. */
export interface AdvanceValues {
  contactId?: string;
  newPersonName?: string;
  date: string;
}

export async function privatePayment(id: string, partnerId?: string, advance?: AdvanceValues): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    if (advance && !advance.date) throw new ServiceError('validation', 'Vul de datum in.');
    await registerPrivatePayment(ctx, {
      id,
      ...(partnerId ? { partnerId } : {}),
      ...(advance ? { date: advance.date, ...(advance.newPersonName === undefined ? { contactId: advance.contactId } : { newPersonName: advance.newPersonName }) } : {}),
    });
    return undefined;
  });
  if (result.ok) {
    revalidatePath('/inkoop');
    revalidatePath(`/inkoop/${id}`);
    revalidatePath('/rapporten', 'layout');
  }
  return result;
}

export async function undoPrivatePayment(id: string, date: string): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    if (!date) throw new ServiceError('validation', 'Vul de datum van de tegenboeking in.');
    await reversePrivatePayment(ctx, { id, date });
    return undefined;
  });
  if (result.ok) {
    revalidatePath('/inkoop');
    revalidatePath(`/inkoop/${id}`);
    revalidatePath('/rapporten', 'layout');
  }
  return result;
}

/** `vatCorrection`: the user knows that the reversal corrects a closed VAT return (B254). */
export async function reverseDocument(id: string, date: string, vatCorrection: boolean): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    if (!date) throw new ServiceError('validation', 'Vul de datum van de tegenboeking in.');
    const draft = await reversePurchaseDocument(ctx, { id, date, vatCorrection });
    return { id: draft.id };
  });
  if (result.ok) {
    revalidatePath('/inkoop');
    revalidatePath(`/inkoop/${id}`);
    redirect(`/inkoop/${result.data.id}`);
  }
  return result;
}
