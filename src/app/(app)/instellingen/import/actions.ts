'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { type AccountTarget, type LedgerImportPreview, type LedgerImportResult, MAX_LEDGER_FILE_BYTES, confirmLedgerImport, uploadLedgerFile } from '@/services/ledger-import';

export async function uploadAuditfile(formData: FormData): Promise<ActionResult<LedgerImportPreview>> {
  const ctx = await requireActionCtx();
  const file = formData.get('file');
  return runAction(async () => {
    if (!(file instanceof File) || file.size === 0) throw new ServiceError('validation', 'Kies een auditfile (.xaf) om te importeren.');
    if (file.size > MAX_LEDGER_FILE_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
    return uploadLedgerFile(ctx, { filename: file.name || 'auditfile.xaf', bytes: new Uint8Array(await file.arrayBuffer()) });
  });
}

export async function confirmAuditfile(input: { documentId: string; accountMapping: Record<string, AccountTarget>; vatCodeMapping: Record<string, string>; startsAtZero?: boolean }): Promise<ActionResult<LedgerImportResult>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => confirmLedgerImport(ctx, input));
  if (r.ok) {
    revalidatePath('/instellingen/import');
    revalidatePath('/', 'layout');
  }
  return r;
}
