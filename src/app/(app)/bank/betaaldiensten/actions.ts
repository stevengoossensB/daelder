'use server';

import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { optionalFile, required } from '@/lib/form-values';
import { requireSessionCtx } from '@/lib/session';
import { attachPleoReceipts, createStripeDrafts } from '@/services/belgium/payment-services';
import { ServiceError } from '@/services/context';

const list = (items: { name: string; reason: string }[]) => (items.length ? ` Overgeslagen: ${items.map((s) => `${s.name} (${s.reason.replace(/\.$/, '')})`).join('; ')}.` : '');

export async function stripeAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const file = await optionalFile(form, 'file');
    if (!file) throw new ServiceError('validation', 'Kies het rapport van Stripe.');
    const r = await createStripeDrafts(ctx, {
      bytes: file.bytes,
      salesAccountId: required(form, 'salesAccountId', 'Kies de omzetrekening.'),
      salesVatCodeId: required(form, 'salesVatCodeId', 'Kies de btw-code van de verkopen.'),
      feesAccountId: required(form, 'feesAccountId', 'Kies de kostenrekening.'),
      feesVatCodeId: required(form, 'feesVatCodeId', 'Kies de btw op de kosten van Stripe.'),
    });
    return { message: `${r.created.length} uitbetaling(en) klaargezet als concept, ${r.alreadyThere} stonden er al.${list(r.skipped.map((s) => ({ name: s.payoutId, reason: s.reason })))}` };
  });
}

export async function receiptsAction(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireSessionCtx();
  return runAction(async () => {
    const files = form.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
    if (files.length === 0) throw new ServiceError('validation', 'Kies de bonnen van Pleo.');
    const r = await attachPleoReceipts(ctx, { files: await Promise.all(files.map(async (f) => ({ filename: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))) });
    return { message: `${r.attached.length} bon(nen) toegevoegd bij Inkoop, ${r.alreadyThere} stonden er al.${list(r.skipped)}` };
  });
}
