'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import { parseQuantityMilli } from '@/core/sales-invoice';
import { type ActionResult, runAction } from '@/lib/action';
import { optional, optionalInteger, required, requiredCents, text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { createRecurringInvoice, prepareRecurringInvoices, updateRecurringInvoice } from '@/services/recurring-invoices';

function values(form: FormData) {
  const lines = [];
  for (let i = 1; form.has(`description-${i}`); i++) {
    if (form.get(`drop-${i}`)) continue;
    let quantityMilli: number;
    try {
      quantityMilli = parseQuantityMilli(text(form, `quantity-${i}`));
    } catch {
      throw new ServiceError('validation', `Regel ${i}: geen geldig aantal.`);
    }
    lines.push({
      productId: optional(form, `product-${i}`) ?? null,
      description: text(form, `description-${i}`),
      quantityMilli,
      unitPriceCents: requiredCents(form, `price-${i}`, `Regel ${i}, prijs`),
      vatCodeId: optional(form, `vat-${i}`),
      revenueAccountId: optional(form, `account-${i}`),
    });
  }
  const intervalMonths = optionalInteger(form, 'intervalMonths', 'Om de hoeveel maanden');
  if (intervalMonths === undefined) throw new ServiceError('validation', 'Vul in om de hoeveel maanden de factuur terugkeert.');
  return { intervalMonths, nextDate: required(form, 'nextDate', 'Vul de volgende datum in.'), endDate: optional(form, 'endDate') ?? null, reference: text(form, 'reference'), notes: text(form, 'notes'), lines };
}

export async function createAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const r = await createRecurringInvoice(ctx, { invoiceId: required(form, 'invoiceId', 'Kies een factuur.'), ...values(form) });
    // A first date of today gets its draft at once, not within the hour.
    await prepareRecurringInvoices(ctx);
    revalidatePath('/verkoop');
    return { href: `/verkoop/terugkerend/${r.id}` };
  });
}

export async function updateAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await updateRecurringInvoice(ctx, { id: required(form, 'id', 'Kies een terugkerende factuur.'), ...values(form) });
    await prepareRecurringInvoices(ctx);
    revalidatePath('/verkoop');
    return { message: 'Opgeslagen.' };
  });
}

export async function statusAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const status = text(form, 'status');
    if (status !== 'active' && status !== 'paused' && status !== 'stopped') throw new ServiceError('validation', 'Kies een status.');
    await updateRecurringInvoice(ctx, { id: required(form, 'id', 'Kies een terugkerende factuur.'), status });
    if (status === 'active') await prepareRecurringInvoices(ctx);
    revalidatePath('/verkoop');
    return { message: status === 'active' ? 'Hervat.' : status === 'paused' ? 'Gepauzeerd.' : 'Gestopt.' };
  });
}
