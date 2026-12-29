'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { collectPurchaseMail } from '@/services/mail-collect';

const count = (n: number, one: string, more: string) => (n === 1 ? `1 ${one}` : `${n} ${more}`);

export async function collectMail(): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const r = await collectPurchaseMail(ctx);
    const parts = [
      r.mails + r.unreadable + r.withoutInvoice === 0 ? 'Er zijn geen nieuwe mails.' : `${count(r.drafts, 'nieuw concept', 'nieuwe concepten')} uit ${count(r.mails, 'mail', 'mails')}.`,
      r.unreadable > 0 && `${count(r.unreadable, 'mail kon', 'mails konden')} niet worden ingelezen.`,
      r.withoutInvoice > 0 && `${count(r.withoutInvoice, 'mail zonder factuur is', 'mails zonder factuur zijn')} in de map blijven staan.`,
      r.more && 'Er staan nog meer mails klaar. Haal ze nog een keer op, of wacht op de volgende ronde.',
    ];
    return { message: parts.filter(Boolean).join(' ') };
  });
  // Also when it stopped halfway: what came in before that is there.
  revalidatePath('/inkoop');
  return result;
}
