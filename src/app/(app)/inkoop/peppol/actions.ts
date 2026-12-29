'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { fetchPeppolInbox } from '@/services/belgium/peppol-receive';

export async function fetchPeppol(): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  const result = await runAction(async () => {
    const { received, unreadable } = await fetchPeppolInbox(ctx);
    if (received === 0) return { message: 'Er zijn geen nieuwe facturen.' };
    return { message: `${received === 1 ? '1 nieuw bericht' : `${received} nieuwe berichten`} opgehaald.${unreadable ? ` ${unreadable} daarvan kon Daelder niet inlezen.` : ''}` };
  });
  // Also when it stopped halfway: what came in before that is there.
  revalidatePath('/inkoop');
  return result;
}
