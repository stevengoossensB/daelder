'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalFile, text } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { deleteFiledAccounts, importFiledAccounts } from '@/services/belgium/filed-accounts';
import { ServiceError } from '@/services/context';

export async function importFilingAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const file = await optionalFile(form, 'file');
    if (!file) throw new ServiceError('validation', 'Kies het XBRL-bestand van de jaarrekening.');
    const filed = await importFiledAccounts(ctx, { ...file, opening: form.get('opening') !== null });
    return { message: filed.opening ? 'Ingelezen. De beginbalans staat klaar als concept.' : 'Ingelezen, zonder beginbalans.' };
  });
}

export async function deleteFilingAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    await deleteFiledAccounts(ctx, { id: text(form, 'id') });
    return {};
  });
}
