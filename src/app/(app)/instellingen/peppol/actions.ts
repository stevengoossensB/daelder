'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import type { PeppolEnvironment } from '@/core/belgium/peppol';
import { type ActionResult, runAction } from '@/lib/action';
import { text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { removePeppolSettings, savePeppolSettings } from '@/services/belgium/peppol-settings';

/** FormData, because the development server prints the plain arguments of an action, and one of these is a key. */
export async function savePeppol(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    // The service refuses an environment it does not know.
    await savePeppolSettings(ctx, { environment: text(form, 'environment') as PeppolEnvironment, apiKey: text(form, 'apiKey') || undefined, receive: form.get('receive') === 'on' });
    revalidatePath('/', 'layout');
    return { message: 'De verbinding werkt en is opgeslagen.' };
  });
}

export async function removePeppol(): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await removePeppolSettings(ctx);
    revalidatePath('/', 'layout');
    return { message: 'De koppeling is gewist.' };
  });
}
