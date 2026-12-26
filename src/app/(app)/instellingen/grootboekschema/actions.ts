'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { createLedgerAccount, deleteLedgerAccount, updateLedgerAccount } from '@/services/ledger-accounts';

type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';

async function done<T>(r: ActionResult<T>): Promise<ActionResult<T>> {
  if (r.ok) revalidatePath('/instellingen/grootboekschema');
  return r;
}

export async function addAccount(values: { code: string; name: string; type: AccountType }): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  return done(await runAction(async () => {
    await createLedgerAccount(ctx, { code: values.code.trim(), name: values.name, type: values.type });
    return undefined;
  }));
}

export async function renameAccount(id: string, name: string): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  return done(await runAction(async () => {
    await updateLedgerAccount(ctx, { id, name });
    return undefined;
  }));
}

export async function setAccountArchived(id: string, archived: boolean): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  return done(await runAction(async () => {
    await updateLedgerAccount(ctx, { id, archived });
    return undefined;
  }));
}

export async function removeAccount(id: string): Promise<ActionResult> {
  const ctx = await requireActionCtx();
  return done(await runAction(async () => {
    await deleteLedgerAccount(ctx, { id });
    return undefined;
  }));
}
