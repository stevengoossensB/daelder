'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalFile, required } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { attachPaymentDocument, detachPaymentDocument } from '@/services/payment-documents';

const id = (form: FormData) => required(form, 'id', 'Kies een betaling.');

export async function attachAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const file = await optionalFile(form, 'file');
    if (!file) throw new ServiceError('validation', 'Kies een bestand.');
    await attachPaymentDocument(ctx, { id: id(form), ...file });
    return { message: 'De bon is toegevoegd.' };
  });
}

export async function detachAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await detachPaymentDocument(ctx, { id: id(form) });
    return { message: 'De bon is losgekoppeld.' };
  });
}
