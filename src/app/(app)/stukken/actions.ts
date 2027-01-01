'use server';

import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { type EntryDocumentTarget, attachEntryDocument, removeEntryDocument } from '@/services/entry-documents';
import { MAX_UPLOAD_BYTES } from '@/services/upload-limit';

/** Adds a file to a manual entry or bank transaction (B238). */
export async function attachDocument(target: EntryDocumentTarget, formData: FormData): Promise<ActionResult<{ alreadyAttached: boolean }>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const file = formData.get('file');
    if (!(file instanceof File) || file.size === 0) throw new ServiceError('validation', 'Kies een bestand om te uploaden.');
    if (file.size > MAX_UPLOAD_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
    const { alreadyAttached } = await attachEntryDocument(ctx, { target, filename: file.name || 'stuk', bytes: new Uint8Array(await file.arrayBuffer()) });
    return { alreadyAttached };
  });
}

export async function removeDocument(id: string): Promise<ActionResult<void>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await removeEntryDocument(ctx, { id });
  });
}
