'use server';

import { revalidatePath } from 'next/cache';
import { parseEuro } from '@/core/money';
import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { MAX_SALES_IMPORT_BYTES, type SalesImportPreview, type SalesImportResult, importSalesInvoices, previewSalesImport } from '@/services/belgium/sales-import';
import { ServiceError } from '@/services/context';

/** The choices above the preview; empty means the proposal of the app. */
export interface ImportOptions {
  /** Column numbers of a table, null to follow the titles. */
  mapping: Record<string, number> | null;
  revenueAccountId: string;
  zeroVatCode: string;
}

async function filesOf(form: FormData) {
  const files = form.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) throw new ServiceError('validation', 'Kies minstens één bestand.');
  if (files.reduce((n, f) => n + f.size, 0) > MAX_SALES_IMPORT_BYTES) throw new ServiceError('validation', 'De bestanden zijn samen groter dan 20 MB. Lees ze in delen in.');
  return Promise.all(files.map(async (f) => ({ filename: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
}

const optionsOf = (o: ImportOptions) =>
  ({ mapping: o.mapping ?? undefined, revenueAccountId: o.revenueAccountId || undefined, zeroVatCode: o.zeroVatCode || undefined }) as Pick<Parameters<typeof previewSalesImport>[1], 'mapping' | 'revenueAccountId' | 'zeroVatCode'>;

export async function previewImport(form: FormData, options: ImportOptions): Promise<ActionResult<SalesImportPreview>> {
  const ctx = await requireActionCtx();
  return runAction(async () => previewSalesImport(ctx, { files: await filesOf(form), ...optionsOf(options) }));
}

export async function confirmImport(form: FormData, options: ImportOptions, input: { token: string; numbers: string[]; open: Record<string, string>; openAccountId: string }): Promise<ActionResult<SalesImportResult>> {
  const ctx = await requireActionCtx();
  const r = await runAction(async () => {
    const open: Record<string, number> = {};
    for (const [number, text] of Object.entries(input.open)) {
      try {
        open[number] = text.trim() === '' ? 0 : parseEuro(text);
      } catch {
        throw new ServiceError('validation', `Factuur ${number}: geen geldig openstaand bedrag, bijvoorbeeld 100,00.`);
      }
      if (open[number] < 0) throw new ServiceError('validation', `Factuur ${number}: het openstaande bedrag kan niet negatief zijn.`);
    }
    return importSalesInvoices(ctx, { files: await filesOf(form), ...optionsOf(options), token: input.token, numbers: input.numbers, open, openAccountId: input.openAccountId || undefined });
  });
  if (r.ok) revalidatePath('/', 'layout');
  return r;
}
