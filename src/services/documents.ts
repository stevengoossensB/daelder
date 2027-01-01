import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { administrations, documents } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { signDocumentUrl } from '@/lib/signed-url';
import { getStorage, storageKey } from '@/lib/storage';
import { type Ctx, notFound } from './context';
import { parseInput, read } from './run';

export type DocumentKind = 'purchase' | 'sales_pdf' | 'bank_file' | 'ledger_file' | 'logo' | 'export' | 'attachment' | 'vat_correction' | 'peppol';

export const documentSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  originalFilename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  sha256: z.string(),
  salesInvoiceId: z.uuid().nullable(),
  createdAt: z.string(),
});
export type DocumentMeta = z.infer<typeof documentSchema>;

export const documentWithUrlSchema = documentSchema.extend({ downloadUrl: z.url(), downloadUrlExpiresAt: z.string() });

const columns = {
  id: documents.id,
  kind: documents.kind,
  originalFilename: documents.originalFilename,
  mimeType: documents.mimeType,
  sizeBytes: documents.sizeBytes,
  sha256: documents.sha256,
  salesInvoiceId: documents.salesInvoiceId,
  createdAt: documents.createdAt,
  storageKey: documents.storageKey,
};

const EXTENSIONS: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/heic': 'heic', 'image/webp': 'webp', 'text/csv': 'csv', 'application/xml': 'xml', 'application/gzip': 'gz', 'text/xml': 'xml', 'text/plain': 'txt', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/zip': 'zip' };

function toDto(r: { createdAt: Date; storageKey: string } & Omit<DocumentMeta, 'createdAt'>): DocumentMeta {
  const { storageKey: _key, createdAt, ...rest } = r;
  return { ...rest, createdAt: createdAt.toISOString() };
}

/**
 * Stores bytes under the administration's prefix and records the document, inside the caller's
 * transaction. Content-addressed: the same bytes give the same document. A rolled back transaction
 * leaves at most an unreferenced file. An administration that is being deleted gets no file any more: its files
 * are removed right after its rows, and nobody would look for a later one.
 */
export async function storeDocument(
  tx: Tx,
  ctx: Ctx,
  input: { kind: DocumentKind; filename: string; mimeType: string; bytes: Uint8Array; salesInvoiceId?: string | null; derivedFromDocumentId?: string | null },
): Promise<DocumentMeta> {
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const [existing] = await tx.select(columns).from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.sha256, sha256)));
  if (existing) return toDto(existing);
  const [present] = await tx.select({ id: administrations.id }).from(administrations).where(eq(administrations.id, ctx.administrationId)).for('key share');
  if (!present) throw notFound('Administratie');
  const key = storageKey(ctx.administrationId, input.kind, sha256, EXTENSIONS[input.mimeType]);
  await getStorage().put(key, input.bytes, input.mimeType);
  const [row] = await tx
    .insert(documents)
    .values({
      administrationId: ctx.administrationId,
      storageKey: key,
      originalFilename: input.filename.slice(0, 255),
      mimeType: input.mimeType,
      sizeBytes: input.bytes.byteLength,
      sha256,
      kind: input.kind,
      salesInvoiceId: input.salesInvoiceId ?? null,
      derivedFromDocumentId: input.derivedFromDocumentId ?? null,
      uploadedByUserId: ctx.userId,
      uploadedVia: ctx.source,
    })
    .returning(columns);
  if (!row) throw new Error('document insert returned nothing');
  return toDto(row);
}

/** Metadata plus a download URL that is valid for five minutes. */
export async function getDocument(ctx: Ctx, id: string): Promise<z.infer<typeof documentWithUrlSchema>> {
  const did = parseInput(z.uuid(), id);
  const meta = await read(ctx, async (tx) => {
    const [row] = await tx.select(columns).from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.id, did)));
    if (!row) throw notFound('Document');
    return toDto(row);
  });
  const signed = signDocumentUrl({ administrationId: ctx.administrationId, userId: ctx.userId, documentId: meta.id, clientId: ctx.clientId });
  return { ...meta, downloadUrl: signed.url, downloadUrlExpiresAt: signed.expiresAt };
}

/** The document and its bytes. */
export async function readDocument(ctx: Ctx, id: string): Promise<{ meta: DocumentMeta; bytes: Uint8Array }> {
  const did = parseInput(z.uuid(), id);
  const row = await read(ctx, async (tx) => {
    const [r] = await tx.select(columns).from(documents).where(and(eq(documents.administrationId, ctx.administrationId), eq(documents.id, did)));
    if (!r) throw notFound('Document');
    return r;
  });
  return { meta: toDto(row), bytes: await getStorage().get(row.storageKey) };
}
