import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { MAIL_FAILURE_TEXTS, MAIL_STATUSES, shownMailStatus } from '@/core/invoice-mail';
import { invoiceEmails } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import type { Ctx } from './context';
import { userNames } from './user-names';

/** What was mailed to the customer about one invoice. Without the text, so that this can go to an MCP client. */
export const invoiceMailSchema = z.object({
  id: z.uuid(),
  to: z.string(),
  subject: z.string(),
  /** sent: the mail server took it, which does not say that it was delivered. failed: certainly not sent. unknown: nobody knows. */
  status: z.enum(MAIL_STATUSES),
  /** Why it failed or is unknown. */
  problem: z.string().nullable(),
  sentBy: z.string().nullable(),
  createdAt: z.string(),
  /** Only there when the e-invoice (UBL) went along with the PDF, in a Belgian administration. */
  eInvoice: z.literal(true).optional(),
  /** Only there when this was a reminder: 1 for the first (BE78). */
  reminder: z.number().int().optional(),
});
export type InvoiceMailItem = z.infer<typeof invoiceMailSchema>;
export type InvoiceMailWithText = InvoiceMailItem & { sequenceNo: number; body: string };

/** Newest first. */
export async function loadInvoiceMails(tx: Tx, ctx: Ctx, invoiceId: string): Promise<InvoiceMailWithText[]> {
  const rows = await tx
    .select()
    .from(invoiceEmails)
    .where(and(eq(invoiceEmails.administrationId, ctx.administrationId), eq(invoiceEmails.salesInvoiceId, invoiceId)))
    .orderBy(desc(invoiceEmails.sequenceNo));
  const names = await userNames(tx, rows.map((r) => r.createdByUserId));
  const now = new Date();
  return rows.map((r) => {
    const status = shownMailStatus(r.status, r.createdAt, now);
    const failure = r.failure ?? (status === 'unknown' ? 'interrupted' : null);
    return {
      id: r.id,
      sequenceNo: r.sequenceNo,
      to: r.recipient,
      subject: r.subject,
      body: r.body,
      status,
      problem: failure && MAIL_FAILURE_TEXTS[failure],
      sentBy: names.get(r.createdByUserId) ?? null,
      createdAt: r.createdAt.toISOString(),
      ...(r.withEInvoice && { eInvoice: true as const }),
      ...(r.reminderNo !== null && { reminder: r.reminderNo }),
    };
  });
}
