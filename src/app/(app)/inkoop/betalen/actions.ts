'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import { formatEuro, parseEuro } from '@/core/money';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { createPaymentFile, withdrawPaymentFile } from '@/services/payment-files';

export interface PaymentFileValues {
  bankAccountId: string;
  executionDate: string;
  confirmed: boolean;
  items: { documentId: string; supplier: string; credit: boolean; amount: string; iban: string; reference: string }[];
}

export async function makePaymentFile(v: PaymentFileValues): Promise<ActionResult<{ id: string }>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const items = v.items.map((i) => {
      const cents = parseEuro(i.amount);
      if (cents <= 0) throw new ServiceError('validation', `Vul voor ${i.supplier} een bedrag in van meer dan ${formatEuro(0)}.`);
      // A credit note is typed as what it takes off, and has no account or reference of its own.
      return i.credit ? { documentId: i.documentId, amountCents: -cents } : { documentId: i.documentId, amountCents: cents, iban: i.iban, reference: i.reference };
    });
    const file = await createPaymentFile(ctx, { bankAccountId: v.bankAccountId, executionDate: v.executionDate, confirmed: v.confirmed, items });
    revalidatePath('/inkoop/betalen');
    return file;
  });
}

export async function withdraw(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await withdrawPaymentFile(ctx, { id: String(form.get('id') ?? '') });
    revalidatePath('/inkoop/betalen');
    return { message: 'Ingetrokken. De facturen kunnen weer in een ander bestand.' };
  });
}
