'use server';

import { revalidatePath } from 'next/cache';
import type { FormOutcome } from '@/components/action-form';
import { type ActionResult, runAction } from '@/lib/action';
import { text } from '@/lib/form-values';
import { requireActionCtx } from '@/lib/session';
import { saveFilingContact } from '@/services/belgium/filing-contact';

export async function saveContact(form: FormData): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const f = (name: string) => text(form, name);
    await saveFilingContact(ctx, {
      contact: {
        office: f('office'), enterpriseNumber: f('enterpriseNumber'), firstName: f('firstName'), lastName: f('lastName'), position: f('position'), street: f('street'), number: f('number'),
        postalCode: f('postalCode'), city: f('city'), email: f('email'), phone: f('phone'), filesVat: form.get('filesVat') !== null,
      },
    });
    revalidatePath('/', 'layout');
    return { message: 'De contactpersoon is bewaard.' };
  });
}

export async function removeContact(): Promise<ActionResult<FormOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    await saveFilingContact(ctx, { contact: null });
    revalidatePath('/', 'layout');
    return { message: 'De contactpersoon is weggehaald.' };
  });
}
