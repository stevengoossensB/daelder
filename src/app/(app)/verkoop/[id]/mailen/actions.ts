'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { type MailInvoiceResult, mailInvoice } from '@/services/invoice-mails';

export interface MailValues {
  invoiceId: string;
  to: string;
  subject: string;
  body: string;
  sequenceNo: number;
  saveAddress: boolean;
  reminderOpenCents?: number;
}

/** Back to the invoice, which shows what became of it. Only a mail that certainly did not go out stays on the form. */
export async function sendMail(values: MailValues): Promise<ActionResult<MailInvoiceResult>> {
  const ctx = await requireActionCtx();
  const result = await runAction(() => mailInvoice(ctx, values));
  if (result.ok) {
    revalidatePath(`/verkoop/${values.invoiceId}`);
    if (result.data.status !== 'failed') redirect(`/verkoop/${values.invoiceId}`);
  }
  return result;
}
