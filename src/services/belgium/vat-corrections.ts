import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { CORRECTION_GRIDS, buildVatCorrection } from '@/core/belgium/vat-correction';
import { UPLOAD_EXTENSIONS, detectUploadType } from '@/core/file-type';
import { ledgerAccounts } from '@/db/schema/public';
import { isLocked } from '../closing';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';
import { storeDocument } from '../documents';
import { type ManualEntry, insertManualEntryDraft, manualEntryView } from '../manual-entries';
import { mutate, parseInput } from '../run';
import { limitUploads } from '../upload-limit';
import { systemAccount } from '../vat-return';

/**
 * A VAT correction in grid 61 or 62 of the Belgian return (docs/beslissingen-belgie.md BE28). It prepares a memoriaal
 * draft with the reason as description; the user checks it and makes it final in the app, like every memoriaal.
 */

const ONLY = 'Een btw-regularisatie in rooster 61 of 62';
export const MAX_CORRECTION_FILE_BYTES = 20 * 1024 * 1024;
/** These hold what a customer or supplier owes, or the VAT itself: the other side of a correction is a cost, an income or a balance. */
const NOT_THE_OTHER_SIDE = ['vat_payable', 'vat_receivable', 'debtors', 'creditors'];

export const createVatCorrectionDraftInput = z
  .object({
    /** 61: in favour of the State. 62: in favour of the business. */
    grid: z.enum(CORRECTION_GRIDS),
    /** In an open VAT period: the return the correction goes into (BE16). */
    date: z.iso.date(),
    amountCents: z.number().int().min(1).max(1e13),
    /** The other side of the entry. */
    ledgerAccountId: z.uuid(),
    reason: z.string().trim().min(3).max(400),
    /** What the correction is based on: a pdf or a photo. */
    file: z.object({ filename: z.string().trim().min(1).max(255), bytes: z.instanceof(Uint8Array) }).strict().optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export async function createVatCorrectionDraft(ctx: Ctx, input: z.input<typeof createVatCorrectionDraftInput>): Promise<ManualEntry> {
  const { idempotencyKey, file, ...data } = parseInput(createVatCorrectionDraftInput, input);
  const type = file ? detectUploadType(file.bytes) : null;
  if (file) {
    if (file.bytes.byteLength > MAX_CORRECTION_FILE_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
    if (!type || type === 'image/heic') throw new ServiceError('validation', 'Voeg een pdf of een foto (jpeg, png of webp) toe.');
    limitUploads(ctx);
  }
  const sha256 = file ? createHash('sha256').update(file.bytes).digest('hex') : null;
  return mutate(ctx, { action: 'vat_correction.create_draft', entityType: 'manual_entry', input: { ...data, sha256 }, idempotencyKey }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    if (await isLocked(tx, ctx, data.date, ['vat', 'full'])) {
      throw new ServiceError('validation', 'De btw-periode van deze datum is afgesloten. Kies een datum in een open periode: een correctie gaat mee in de eerstvolgende aangifte.');
    }
    const [other] = await tx.select().from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.id, data.ledgerAccountId)));
    if (!other || other.archivedAt) throw new ServiceError('validation', 'Kies een tegenrekening uit het rekeningschema.');
    if (other.systemRole && NOT_THE_OTHER_SIDE.includes(other.systemRole)) {
      throw new ServiceError('validation', `${other.code} ${other.name} kan niet de tegenrekening zijn. Gaat het om een factuur, maak dan een creditnota (rooster 63 of 64).`);
    }
    const lines = buildVatCorrection({
      grid: data.grid,
      amountCents: data.amountCents,
      accounts: { vatPayable: await systemAccount(tx, ctx, 'vat_payable', 'Verschuldigde btw'), vatReceivable: await systemAccount(tx, ctx, 'vat_receivable', 'Terugvorderbare btw') },
      counterAccountId: other.id,
    });
    const document = file && type ? await storeDocument(tx, ctx, { kind: 'vat_correction', filename: `${file.filename.replace(/\.[^.]*$/, '') || 'document'}.${UPLOAD_EXTENSIONS[type]}`, mimeType: type, bytes: file.bytes }) : null;
    const row = await insertManualEntryDraft(tx, ctx, {
      date: data.date,
      description: `Btw-regularisatie rooster ${data.grid}: ${data.reason}`,
      lines: lines.map((l) => ({ ledgerAccountId: l.accountId, amountCents: l.amountCents, description: null, vatCodeId: null, ...(l.vatGrid ? { vatGrid: l.vatGrid } : {}), salesInvoiceId: null, purchaseDocumentId: null })),
      documentId: document?.id,
    });
    return { result: await manualEntryView(tx, ctx, row), entityId: row.id, summary: { grid: data.grid, amountCents: data.amountCents, documentId: document?.id ?? null } };
  });
}
