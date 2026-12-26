import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { administrations } from '@/db/schema/public';
import { type Ctx, ServiceError } from './context';
import { type DocumentMeta, storeDocument } from './documents';
import { mutate, parseInput, read } from './run';
import { limitUploads } from './upload-limit';

const LOGO_TYPES = ['image/png', 'image/jpeg'] as const;
export const MAX_LOGO_BYTES = 1024 * 1024;

/** Uploads the logo for the invoice PDF (PNG or JPEG, at most 1 MB) and makes it the current logo. */
export async function uploadLogo(ctx: Ctx, input: { filename: string; mimeType: string; bytes: Uint8Array }): Promise<DocumentMeta> {
  const data = parseInput(z.object({ filename: z.string().min(1).max(255), mimeType: z.enum(LOGO_TYPES), bytes: z.instanceof(Uint8Array) }).strict(), input);
  if (data.bytes.byteLength === 0 || data.bytes.byteLength > MAX_LOGO_BYTES) throw new ServiceError('validation', 'Het logo is een PNG of JPEG van hoogstens 1 MB.');
  limitUploads(ctx);
  const png = data.bytes[0] === 0x89 && data.bytes[1] === 0x50 && data.bytes[2] === 0x4e && data.bytes[3] === 0x47;
  const jpeg = data.bytes[0] === 0xff && data.bytes[1] === 0xd8;
  if ((data.mimeType === 'image/png' && !png) || (data.mimeType === 'image/jpeg' && !jpeg)) throw new ServiceError('validation', 'Het bestand is geen geldige PNG of JPEG.');
  return mutate(ctx, { action: 'administration.upload_logo', entityType: 'administration', input: { filename: data.filename, size: data.bytes.byteLength } }, async (tx) => {
    const doc = await storeDocument(tx, ctx, { kind: 'logo', filename: data.filename, mimeType: data.mimeType, bytes: data.bytes });
    await tx.update(administrations).set({ logoDocumentId: doc.id }).where(eq(administrations.id, ctx.administrationId));
    return { result: doc, entityId: ctx.administrationId, summary: { logoDocumentId: doc.id } };
  });
}

export async function removeLogo(ctx: Ctx): Promise<void> {
  await mutate(ctx, { action: 'administration.remove_logo', entityType: 'administration', input: {} }, async (tx) => {
    await tx.update(administrations).set({ logoDocumentId: null }).where(eq(administrations.id, ctx.administrationId));
    return { result: undefined, entityId: ctx.administrationId };
  });
}

/** The id of the current logo document, or null. */
export async function getLogoDocumentId(ctx: Ctx): Promise<string | null> {
  return read(ctx, async (tx) => {
    const [row] = await tx.select({ id: administrations.logoDocumentId }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    return row?.id ?? null;
  });
}
