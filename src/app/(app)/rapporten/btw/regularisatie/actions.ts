'use server';

import { revalidatePath } from 'next/cache';
import { MoneyError, parseEuro } from '@/core/money';
import { type ActionResult, runAction } from '@/lib/action';
import { requireSessionCtx } from '@/lib/session';
import { createVatCorrectionDraft } from '@/services/belgium/vat-corrections';
import { ServiceError } from '@/services/context';

const text = (f: FormData, name: string) => {
  const v = f.get(name);
  return typeof v === 'string' ? v.trim() : '';
};

/** The amount becomes integer cents here; no floating point. */
function cents(value: string): number {
  let n = 0;
  try {
    n = parseEuro(value);
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
  }
  if (n <= 0) throw new ServiceError('validation', 'Vul het btw-bedrag in, groter dan 0, bijvoorbeeld 1.234,56.');
  return n;
}

export async function createCorrectionAction(form: FormData): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireSessionCtx();
  const r = await runAction(async () => {
    const grid = text(form, 'grid');
    if (grid !== '61' && grid !== '62') throw new ServiceError('validation', 'Kies in wiens voordeel de correctie is.');
    if (!text(form, 'date')) throw new ServiceError('validation', 'Vul de datum in.');
    const amountCents = cents(text(form, 'amount'));
    if (!text(form, 'account')) throw new ServiceError('validation', 'Kies een tegenrekening.');
    if (text(form, 'reason').length < 3) throw new ServiceError('validation', 'Vul de reden van de correctie in.');
    const file = form.get('file');
    const e = await createVatCorrectionDraft(ctx, {
      grid,
      date: text(form, 'date'),
      amountCents,
      ledgerAccountId: text(form, 'account'),
      reason: text(form, 'reason'),
      ...(file instanceof File && file.size > 0 ? { file: { filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } } : {}),
    });
    return { id: e.id };
  });
  if (r.ok) revalidatePath('/memoriaal');
  return r;
}
