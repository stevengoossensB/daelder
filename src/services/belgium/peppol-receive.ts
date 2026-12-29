import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { PEPPOL_ENVIRONMENTS } from '@/core/belgium/peppol';
import { looksLikeXml } from '@/core/belgium/ubl';
import { peppolReceipts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { MAX_FAILURES, PeppolProviderError, isConnectionFailure } from '@/lib/peppol';
import { type Ctx, ServiceError, notFound } from '../context';
import { requireCountry } from '../country';
import { readDocument, storeDocument } from '../documents';
import { uploadPurchaseDocument } from '../purchases';
import { mutate, parseInput, read, requirePermission } from '../run';
import { type Connection, limitPeppol, noteInboxCheck, peppolConnection, peppolError } from './peppol-settings';
import { loadDeliveries, peppolDeliverySchema } from './peppol-send';

/**
 * Receiving through Peppol (docs/beslissingen-belgie.md BE67). Each message becomes a purchase draft, as if its file
 * was uploaded; nothing is booked. The provider only hears that we have it after the original is stored here, and what
 * cannot be read is stored too, with the reason.
 */

export const peppolReceiptSchema = z.object({
  id: z.uuid(),
  environment: z.enum(PEPPOL_ENVIRONMENTS),
  sender: z.string().describe('Het Peppol-adres van de afzender.'),
  documentId: z.uuid().describe('Het originele bestand (get_document).'),
  purchaseDocumentId: z.uuid().nullable().describe('Het inkoopstuk (get_purchase_document); null als het niet kon worden ingelezen of als het concept verwijderd is.'),
  problem: z.string().nullable().describe('Waarom er geen inkoopstuk van gemaakt is.'),
  receivedAt: z.string(),
});
export type PeppolReceipt = z.infer<typeof peppolReceiptSchema>;

/** More than this waits for the next time. */
const MAX_PER_ROUND = 100;

export const fetchPeppolResultSchema = z.object({
  received: z.number().int().describe('Nieuwe berichten die nu bewaard zijn.'),
  unreadable: z.number().int().describe('Hoeveel daarvan niet konden worden ingelezen. Het originele bestand is bewaard.'),
});
export type FetchPeppolResult = z.infer<typeof fetchPeppolResultSchema>;

/** One process serves the app; asking while it is busy waits for the same answer. */
const busy = new Map<string, Promise<FetchPeppolResult>>();

export async function fetchPeppolInbox(ctx: Ctx): Promise<FetchPeppolResult> {
  await requirePermission(ctx, 'peppol.receive');
  const running = busy.get(ctx.administrationId);
  if (running) return running;
  const round = fetchOnce(ctx).finally(() => busy.delete(ctx.administrationId));
  busy.set(ctx.administrationId, round);
  return round;
}

async function fetchOnce(ctx: Ctx): Promise<FetchPeppolResult> {
  const connection = await peppolConnection(ctx);
  if (!connection.receive) throw new ServiceError('validation', 'Ontvangen via Peppol staat uit. Een eigenaar zet het aan bij Instellingen, Peppol.');
  limitPeppol(ctx);
  const out = { received: 0, unreadable: 0 };
  const seen = new Set<string>();
  const failures: unknown[] = [];
  try {
    while (seen.size < MAX_PER_ROUND) {
      const fresh = (await connection.api.unconfirmed()).filter((m) => !seen.has(m.id));
      if (fresh.length === 0) break;
      for (const m of fresh) {
        seen.add(m.id);
        let stored;
        try {
          stored = await receive(ctx, connection, m);
        } catch (e) {
          // One message that does not work does not keep the others waiting. It comes back the next time.
          failures.push(e);
          if (failures.filter(isConnectionFailure).length === MAX_FAILURES) throw failures[0];
          continue;
        }
        if (stored) {
          out.received += 1;
          if (stored.problem) out.unreadable += 1;
        }
      }
    }
    if (failures.length > 0) throw failures[0];
  } catch (e) {
    const problem = e instanceof PeppolProviderError || e instanceof ServiceError ? e.message : 'Er ging iets mis bij het ophalen.';
    await noteInboxCheck(ctx, problem).catch(() => undefined);
    throw peppolError(e);
  }
  await noteInboxCheck(ctx, null);
  return out;
}

const byMessage = (ctx: Ctx, c: Connection, messageId: string) =>
  and(eq(peppolReceipts.administrationId, ctx.administrationId), eq(peppolReceipts.provider, c.provider), eq(peppolReceipts.environment, c.environment), eq(peppolReceipts.providerMessageId, messageId));

/** Stores one message and then confirms it. Null when it was stored before and only the confirmation was missing. */
async function receive(ctx: Ctx, connection: Connection, m: { id: string; sender: string; documentType: string }): Promise<{ problem: string | null } | null> {
  const [known] = await read(ctx, (tx) => tx.select({ id: peppolReceipts.id }).from(peppolReceipts).where(byMessage(ctx, connection, m.id)));
  const stored = known ? null : await store(ctx, connection, m);
  await connection.api.confirm(m.id);
  await read(ctx, (tx) => tx.update(peppolReceipts).set({ confirmedAt: new Date() }).where(byMessage(ctx, connection, m.id)));
  return stored;
}

async function store(ctx: Ctx, connection: Connection, m: { id: string; sender: string; documentType: string }): Promise<{ problem: string | null }> {
  const bytes = await connection.api.content(m.id);
  const filename = `peppol-${m.id}.xml`;
  let purchase: { id: string; documentId: string | null } | null = null;
  let problem: string | null = null;
  try {
    purchase = await uploadPurchaseDocument(ctx, { filename, bytes });
  } catch (e) {
    // What will never work is kept with its reason. Anything else can work the next time, so the message stays unconfirmed.
    if (!(e instanceof ServiceError) || e.code !== 'validation') throw e;
    problem = e.message;
  }
  await mutate(ctx, { action: 'peppol.receive', entityType: 'purchase_document', input: { messageId: m.id } }, async (tx) => {
    const documentId = purchase?.documentId ?? (await storeDocument(tx, ctx, { kind: 'peppol', filename, mimeType: looksLikeXml(bytes) ? 'application/xml' : 'text/plain', bytes })).id;
    await tx.insert(peppolReceipts).values({
      administrationId: ctx.administrationId,
      provider: connection.provider,
      environment: connection.environment,
      providerMessageId: m.id,
      sender: m.sender,
      documentType: m.documentType,
      documentId,
      purchaseDocumentId: purchase?.id ?? null,
      problem,
    });
    return { result: null, entityId: purchase?.id ?? null, summary: { filename, ...(problem ? { reason: problem } : {}) } };
  });
  return { problem };
}

async function loadReceipts(tx: Tx, ctx: Ctx, limit: number): Promise<PeppolReceipt[]> {
  const rows = await tx.select().from(peppolReceipts).where(eq(peppolReceipts.administrationId, ctx.administrationId)).orderBy(desc(peppolReceipts.id)).limit(limit);
  return rows.map((r) => ({ id: r.id, environment: r.environment, sender: r.sender, documentId: r.documentId, purchaseDocumentId: r.purchaseDocumentId, problem: r.problem, receivedAt: r.createdAt.toISOString() }));
}

export const listPeppolInput = z.object({ salesInvoiceId: z.uuid().optional(), limit: z.number().int().min(1).max(100).default(50) }).strict();
export const peppolDocumentsSchema = z.object({ received: z.array(peppolReceiptSchema), sent: z.array(peppolDeliverySchema) });

/** What came in and went out, newest first. With an invoice only what was sent about that one. */
export function listPeppolDocuments(ctx: Ctx, input: z.input<typeof listPeppolInput> = {}): Promise<z.infer<typeof peppolDocumentsSchema>> {
  const { salesInvoiceId, limit } = parseInput(listPeppolInput, input);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', 'Peppol');
    return { received: salesInvoiceId ? [] : await loadReceipts(tx, ctx, limit), sent: await loadDeliveries(tx, ctx, { invoiceId: salesInvoiceId, limit }) };
  });
}

/** The original of one message. */
export async function getPeppolOriginal(ctx: Ctx, receiptId: string): ReturnType<typeof readDocument> {
  const id = parseInput(z.uuid(), receiptId);
  const [row] = await read(ctx, (tx) => tx.select({ documentId: peppolReceipts.documentId }).from(peppolReceipts).where(and(eq(peppolReceipts.administrationId, ctx.administrationId), eq(peppolReceipts.id, id))));
  if (!row) throw notFound('Bericht');
  return readDocument(ctx, row.documentId);
}
