'use server';

import { type ActionResult, runAction } from '@/lib/action';
import { requireActionCtx } from '@/lib/session';
import { type ExportKind, requestExport } from '@/services/export';

export interface ExportOutcome {
  downloadUrl: string;
  filename: string;
  sizeBytes: number;
  notices?: string[];
}

export interface IntervatOptions {
  year: number;
  quarter?: number;
  month?: number;
  askRefund?: boolean;
  noClientListing?: boolean;
}

/** A file for Intervat (BE12); the user uploads it there. */
export async function startIntervatExport(kind: Extract<ExportKind, `intervat_${string}`>, options: IntervatOptions, idempotencyKey: string): Promise<ActionResult<ExportOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const r = await requestExport(ctx, { idempotencyKey, kind, ...options });
    return { downloadUrl: r.downloadUrl, filename: r.originalFilename, sizeBytes: r.sizeBytes };
  });
}

export async function startExport(kind: ExportKind, year: number | undefined, idempotencyKey: string): Promise<ActionResult<ExportOutcome>> {
  const ctx = await requireActionCtx();
  return runAction(async () => {
    const r = await requestExport(ctx, { idempotencyKey, kind, ...(year !== undefined && kind !== 'tables_csv' && kind !== 'documents_zip' ? { year } : {}) });
    return { downloadUrl: r.downloadUrl, filename: r.originalFilename, sizeBytes: r.sizeBytes, notices: r.notices };
  });
}
