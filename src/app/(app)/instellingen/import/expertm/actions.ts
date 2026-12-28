'use server';

import { revalidatePath } from 'next/cache';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import {
  type ExpertmPreview,
  type ExpertmProgress,
  type ExpertmResult,
  compareExpertmBalance,
  confirmExpertmImport,
  expertmProgress,
  listPaidExpertmInvoices,
  previewExpertmImport,
} from '@/services/belgium/expertm-import';
import { ServiceError } from '@/services/context';

export async function askProgress(input: { job: string; filename: string }): Promise<ActionResult<ExpertmProgress>> {
  const ctx = await requireActionCtx();
  return runAction(() => expertmProgress(ctx, input));
}

export async function previewYears(input: { documentId: string; firstYear?: number; lastYear?: number }): Promise<ActionResult<ExpertmPreview>> {
  const ctx = await requireActionCtx();
  return runAction(() => previewExpertmImport(ctx, input));
}

export async function compareBalance(formData: FormData): Promise<ActionResult<Awaited<ReturnType<typeof compareExpertmBalance>>>> {
  const ctx = await requireActionCtx();
  const file = formData.get('file');
  const number = (name: string) => Number(formData.get(name));
  return runAction(async () => {
    if (!(file instanceof File) || file.size === 0) throw new ServiceError('validation', 'Kies een proefbalans (BAL<jaar>.xml).');
    if (file.size > 5 * 1024 * 1024) throw new ServiceError('validation', 'Het bestand is groter dan 5 MB.');
    return compareExpertmBalance(ctx, { documentId: String(formData.get('documentId')), firstYear: number('firstYear'), lastYear: number('lastYear'), year: number('year'), xml: await file.text() });
  });
}

export async function confirmYears(input: Parameters<typeof confirmExpertmImport>[1]): Promise<ActionResult<ExpertmResult>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => confirmExpertmImport(ctx, input));
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}

export async function addPaidInvoices(): Promise<ActionResult<{ sales: number; purchases: number }>> {
  const ctx = await requireActionCtx();
  const r = await runAction(() => listPaidExpertmInvoices(ctx));
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
