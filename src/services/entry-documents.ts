import { createHash } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { UPLOAD_EXTENSIONS, detectUploadType } from '@/core/file-type';
import { bankTransactions, documents, entryDocuments, journalEntries, manualEntries } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { storeDocument } from './documents';
import { mutate, parseInput, requirePermission } from './run';
import { MAX_UPLOAD_BYTES, inUploadTurn, limitUploads } from './upload-limit';

/**
 * Documents with a manual entry or a bank transaction (B238): the contract, letter or calculation behind a booking
 * without a receipt or invoice of its own. Attaching books nothing and is possible at any time, also in a closed
 * period. Taking one away is possible until something was booked with it; the database keeps that rule too
 * (0040_entry_documents.sql). The contents are not read.
 */

const idempotencyKey = z.string().min(1).max(200).optional();

/** Exactly one of the two. */
export const entryDocumentTargetInput = z.union([z.object({ manualEntryId: z.uuid() }).strict(), z.object({ bankTransactionId: z.uuid() }).strict()]);
export type EntryDocumentTarget = z.infer<typeof entryDocumentTargetInput>;

export const entryDocumentSchema = z.object({
  id: z.uuid().describe('Van de koppeling (remove_entry_document).'),
  documentId: z.uuid().describe('Van het bestand (get_document).'),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  attachedAt: z.string(),
});
export type EntryDocument = z.infer<typeof entryDocumentSchema>;

const ofTarget = (ctx: Ctx, target: EntryDocumentTarget) =>
  and(eq(entryDocuments.administrationId, ctx.administrationId), 'manualEntryId' in target ? eq(entryDocuments.manualEntryId, target.manualEntryId) : eq(entryDocuments.bankTransactionId, target.bankTransactionId));

/** The documents with a manual entry or bank transaction, in the order they were attached. */
export async function loadEntryDocuments(tx: Tx, ctx: Ctx, target: EntryDocumentTarget): Promise<EntryDocument[]> {
  const rows = await tx
    .select({ id: entryDocuments.id, documentId: documents.id, filename: documents.originalFilename, mimeType: documents.mimeType, sizeBytes: documents.sizeBytes, attachedAt: entryDocuments.attachedAt })
    .from(entryDocuments)
    .innerJoin(documents, and(eq(documents.administrationId, entryDocuments.administrationId), eq(documents.id, entryDocuments.documentId)))
    .where(ofTarget(ctx, target))
    .orderBy(asc(entryDocuments.id));
  return rows.map((r) => ({ ...r, attachedAt: r.attachedAt.toISOString() }));
}

/** Refuses a manual entry or bank transaction that is not in this administration. Keeps it there until commit. */
export async function requireEntryDocumentTarget(tx: Tx, ctx: Ctx, target: EntryDocumentTarget): Promise<void> {
  const [table, id, name] = 'manualEntryId' in target ? ([manualEntries, target.manualEntryId, 'Memoriaalboeking'] as const) : ([bankTransactions, target.bankTransactionId, 'Banktransactie'] as const);
  const [row] = await tx.select({ id: table.id }).from(table).where(and(eq(table.administrationId, ctx.administrationId), eq(table.id, id))).for('key share');
  if (!row) throw notFound(name);
}

export const attachEntryDocumentInput = z
  .object({
    target: entryDocumentTargetInput,
    filename: z.string().trim().min(1).max(255),
    bytes: z.instanceof(Uint8Array),
    idempotencyKey,
  })
  .strict();

/** Stores a file and links it. The same file with the same booking a second time changes nothing. */
export async function attachEntryDocument(ctx: Ctx, input: z.input<typeof attachEntryDocumentInput>): Promise<EntryDocument & { alreadyAttached: boolean }> {
  const { idempotencyKey: key, target, filename, bytes } = parseInput(attachEntryDocumentInput, input);
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
  limitUploads(ctx);
  return inUploadTurn(ctx, async () => {
    await requirePermission(ctx, 'entry_document.attach');
    const type = detectUploadType(bytes);
    if (!type) throw new ServiceError('validation', 'Upload een pdf, een foto (jpeg, png, webp of heic) of een e-factuur (UBL, xml).');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // Taken away since: the key would say it is there.
    const stillHolds = async (tx: Tx, r: EntryDocument) => (await loadEntryDocuments(tx, ctx, target)).some((d) => d.id === r.id);
    return mutate<EntryDocument & { alreadyAttached: boolean }>(ctx, { action: 'entry_document.attach', entityType: 'entry_document', input: { target, sha256, filename }, idempotencyKey: key, stillHolds }, async (tx) => {
      await requireEntryDocumentTarget(tx, ctx, target);
      const base = filename.replace(/\.[^.]*$/, '') || 'stuk';
      const doc = await storeDocument(tx, ctx, { kind: 'attachment', filename: `${base}.${UPLOAD_EXTENSIONS[type]}`, mimeType: type, bytes });
      const [added] = await tx
        .insert(entryDocuments)
        .values({ administrationId: ctx.administrationId, documentId: doc.id, ...target, attachedByUserId: ctx.userId, attachedVia: ctx.source })
        .onConflictDoNothing()
        .returning({ id: entryDocuments.id });
      const link = (await loadEntryDocuments(tx, ctx, target)).find((d) => d.documentId === doc.id);
      if (!link) throw new Error('entry document is not linked');
      return { result: { ...link, alreadyAttached: !added }, entityId: link.id, summary: { filename: link.filename, documentId: doc.id, ...target, ...(added ? {} : { alreadyAttached: true }) } };
    });
  });
}

export const removeEntryDocumentInput = z.object({ id: z.uuid(), idempotencyKey }).strict();

/** Takes away the link. The stored file stays, as with a deleted receipt. */
export async function removeEntryDocument(ctx: Ctx, input: z.input<typeof removeEntryDocumentInput>): Promise<{ id: string }> {
  const { id, idempotencyKey: key } = parseInput(removeEntryDocumentInput, input);
  return mutate(ctx, { action: 'entry_document.remove', entityType: 'entry_document', input: { id }, idempotencyKey: key }, async (tx) => {
    const [link] = await tx
      .select({ manualEntryId: entryDocuments.manualEntryId, bankTransactionId: entryDocuments.bankTransactionId, documentId: entryDocuments.documentId, filename: documents.originalFilename })
      .from(entryDocuments)
      .innerJoin(documents, and(eq(documents.administrationId, entryDocuments.administrationId), eq(documents.id, entryDocuments.documentId)))
      .where(and(eq(entryDocuments.administrationId, ctx.administrationId), eq(entryDocuments.id, id)));
    if (!link) throw notFound('Stuk');
    // The trigger refuses this as well, and locks; here for a message that says why.
    if (link.manualEntryId) {
      const [entry] = await tx.select({ status: manualEntries.status }).from(manualEntries).where(and(eq(manualEntries.administrationId, ctx.administrationId), eq(manualEntries.id, link.manualEntryId)));
      if (entry?.status !== 'draft') throw new ServiceError('conflict', 'Deze memoriaalboeking is definitief, dus het stuk blijft erbij.');
    } else {
      const [booked] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.bankTransactionId, link.bankTransactionId!))).limit(1);
      if (booked) throw new ServiceError('conflict', 'Deze transactie is geboekt of geboekt geweest, dus het stuk blijft erbij.');
    }
    await tx.delete(entryDocuments).where(and(eq(entryDocuments.administrationId, ctx.administrationId), eq(entryDocuments.id, id)));
    return {
      result: { id },
      entityId: id,
      summary: { filename: link.filename, documentId: link.documentId, ...(link.manualEntryId ? { manualEntryId: link.manualEntryId } : { bankTransactionId: link.bankTransactionId }) },
    };
  });
}
