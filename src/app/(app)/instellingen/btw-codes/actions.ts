'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { type NewVatCode, parseRateBps, toVatCodeInput } from '@/lib/vat-code-form';
import { createVatCode, updateVatCode } from '@/services/vat-codes';

/** Only what was changed: an old code may miss something that is not touched here. */
export interface VatCodeChanges {
  name?: string;
  /** A percentage, as typed. */
  rate?: string;
  invoiceNote?: string;
  archived?: boolean;
}

function done(r: ActionResult): ActionResult {
  if (r.ok) revalidatePath('/instellingen/btw-codes');
  return r;
}

export async function addVatCode(values: NewVatCode): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  return done(await runAction(async () => {
    await createVatCode(ctx, toVatCodeInput(values));
    return undefined;
  }));
}

export async function changeVatCode(id: string, { rate, invoiceNote, ...rest }: VatCodeChanges): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  return done(await runAction(async () => {
    await updateVatCode(ctx, {
      id,
      ...rest,
      ...(rate === undefined ? {} : { rateBps: parseRateBps(rate) }),
      ...(invoiceNote === undefined ? {} : { invoiceNote: invoiceNote.trim() || null }),
    });
    return undefined;
  }));
}
