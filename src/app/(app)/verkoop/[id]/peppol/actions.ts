'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import type { PeppolEnvironment } from '@/core/belgium/peppol';
import { type ActionResult, runAction } from '@/lib/action';
import { text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { refreshPeppolDeliveries, sendPeppolInvoice } from '@/services/belgium/peppol-send';
import { ServiceError } from '@/services/context';

/** Back to the invoice, which shows what became of it. Only what certainly did not go out stays on the form. */
export async function sendPeppol(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  const invoiceId = text(form, 'invoiceId');
  return runAction(async () => {
    const r = await sendPeppolInvoice(ctx, { invoiceId, environment: text(form, 'environment') as PeppolEnvironment, recipient: text(form, 'recipient') });
    revalidatePath(`/verkoop/${invoiceId}`);
    if (r.status === 'failed') throw new ServiceError('validation', `De factuur is niet verstuurd. ${r.problem ?? ''}`.trim());
    return { href: `/verkoop/${invoiceId}` };
  });
}

export async function refreshPeppol(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  const invoiceId = text(form, 'invoiceId');
  return runAction(async () => {
    const changed = await refreshPeppolDeliveries(ctx, { invoiceId });
    revalidatePath(`/verkoop/${invoiceId}`);
    return { message: changed ? 'De status is bijgewerkt.' : 'Er is nog niets nieuws.' };
  });
}
