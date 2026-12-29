import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type PeppolEnvironment, PEPPOL_ENVIRONMENTS, PEPPOL_STATUSES, billingService, eInvoiceAddresses, isSameEInvoice, shownPeppolStatus } from '@/core/belgium/peppol';
import { peppolDeliveries, salesInvoices } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type DeliveryState, MAX_FAILURES, PeppolProviderError, isConnectionFailure } from '@/lib/peppol';
import { type Ctx, ServiceError, notFound } from '../context';
import { readDocument, storeDocument } from '../documents';
import { mutate, parseInput, read, requirePermission } from '../run';
import { userNames } from '../user-names';
import { getEInvoice } from './e-invoice';
import { type Connection, limitPeppol, peppolConnection, peppolError } from './peppol-settings';

/**
 * Sending a final sales invoice through Peppol (docs/beslissingen-belgie.md BE67). As with a mail the row is stored
 * first, the message goes out outside the transaction, and the result comes after it. The database allows one delivery
 * per invoice that did not certainly fail, so asking twice never sends twice.
 */

export const peppolDeliverySchema = z.object({
  id: z.uuid(),
  salesInvoiceId: z.uuid(),
  environment: z.enum(PEPPOL_ENVIRONMENTS).describe('Bij test is er niets naar de klant gegaan.'),
  recipient: z.string().describe('Het Peppol-adres.'),
  status: z.enum(PEPPOL_STATUSES).describe('sending: wordt verstuurd. accepted: de aanbieder heeft de factuur. sent: afgeleverd bij het access point van de klant. failed: zeker niet afgeleverd. unknown: niet bekend.'),
  problem: z.string().nullable(),
  sentBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PeppolDelivery = z.infer<typeof peppolDeliverySchema>;

export async function loadDeliveries(tx: Tx, ctx: Ctx, where: { invoiceId?: string; limit: number }): Promise<PeppolDelivery[]> {
  const rows = await tx
    .select()
    .from(peppolDeliveries)
    .where(and(eq(peppolDeliveries.administrationId, ctx.administrationId), where.invoiceId ? eq(peppolDeliveries.salesInvoiceId, where.invoiceId) : undefined))
    .orderBy(desc(peppolDeliveries.id))
    .limit(where.limit);
  const names = await userNames(tx, rows.map((r) => r.createdByUserId));
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    salesInvoiceId: r.salesInvoiceId,
    environment: r.environment,
    recipient: r.recipient,
    status: shownPeppolStatus(r.status, r.createdAt, now),
    problem: r.problem,
    sentBy: names.get(r.createdByUserId) ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/** Everything sent about one invoice, newest first, for its screen. */
export function listPeppolDeliveries(ctx: Ctx, invoiceId: string): Promise<PeppolDelivery[]> {
  const id = parseInput(z.uuid(), invoiceId);
  return read(ctx, (tx) => loadDeliveries(tx, ctx, { invoiceId: id, limit: 50 }));
}

/** The one that stands in the way of sending in this environment. */
async function active(tx: Tx, ctx: Ctx, invoiceId: string, environment: PeppolEnvironment) {
  const rows = await tx.select().from(peppolDeliveries).where(and(eq(peppolDeliveries.administrationId, ctx.administrationId), eq(peppolDeliveries.salesInvoiceId, invoiceId), eq(peppolDeliveries.environment, environment)));
  return rows.find((r) => r.status !== 'failed');
}

function refuseSecond(status: (typeof PEPPOL_STATUSES)[number]): never {
  throw new ServiceError('conflict', status === 'sent' || status === 'accepted' ? 'Deze factuur is al via Peppol verstuurd. Klopt ze niet, maak dan een creditfactuur.' : 'Van deze factuur is nog niet bekend of ze via Peppol verstuurd is. Vernieuw eerst de status.');
}

export interface PeppolPreview {
  invoiceId: string;
  kind: 'invoice' | 'credit_note';
  number: string;
  customer: string;
  totalCents: number;
  environment: PeppolEnvironment;
  recipient: string;
}

interface Prepared {
  invoice: { kind: 'invoice' | 'credit_note'; number: string };
  recipient: string;
  service: { documentType: string; processType: string };
}

/** Whether it can go out now: nothing was sent yet, and the customer receives this kind of document. */
async function prepare(ctx: Ctx, connection: Connection, invoiceId: string): Promise<Prepared> {
  const file = await getEInvoice(ctx, { id: invoiceId, withPdf: false });
  const invoice = await read(ctx, async (tx) => {
    const [i] = await tx.select({ kind: salesInvoices.kind, number: salesInvoices.number }).from(salesInvoices).where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, invoiceId)));
    if (!i) throw notFound('Factuur');
    const earlier = await active(tx, ctx, invoiceId, connection.environment);
    if (earlier) refuseSecond(shownPeppolStatus(earlier.status, earlier.createdAt, new Date()));
    return { kind: i.kind as 'invoice' | 'credit_note', number: i.number! };
  });
  const addresses = eInvoiceAddresses(file.xml);
  // A test never leaves the own test account: customers are not in the test network.
  const recipient = connection.environment === 'test' ? connection.participantId : addresses.recipient;
  const services = await connection.api.lookup(recipient);
  if (!services) throw new ServiceError('validation', `Je klant is niet te vinden op Peppol (${recipient}). Kijk het ondernemingsnummer na, of vraag je klant of die al via Peppol ontvangt.`);
  const service = billingService(services, invoice.kind);
  if (!service) throw new ServiceError('validation', `Je klant staat op Peppol (${recipient}), maar ontvangt daar geen ${invoice.kind === 'credit_note' ? 'creditfacturen' : 'facturen'}.`);
  return { invoice, recipient, service };
}

/** What would go out, and to whom. Asks the provider whether the customer receives it, and sends nothing. */
export async function previewPeppolInvoice(ctx: Ctx, invoiceId: string): Promise<PeppolPreview> {
  const id = parseInput(z.uuid(), invoiceId);
  await requirePermission(ctx, 'sales_invoice.send_peppol');
  const connection = await peppolConnection(ctx);
  limitPeppol(ctx);
  try {
    const { invoice, recipient } = await prepare(ctx, connection, id);
    const [row] = await read(ctx, (tx) => tx.select({ snapshot: salesInvoices.buyerSnapshot, totalCents: salesInvoices.totalCents }).from(salesInvoices).where(and(eq(salesInvoices.administrationId, ctx.administrationId), eq(salesInvoices.id, id))));
    return { invoiceId: id, ...invoice, customer: (row!.snapshot as { companyName: string }).companyName, totalCents: row!.totalCents!, environment: connection.environment, recipient };
  } catch (e) {
    throw peppolError(e);
  }
}

export const sendPeppolInput = z
  .object({
    invoiceId: z.uuid(),
    /** What the screen showed; refused when it changed in between. */
    environment: z.enum(PEPPOL_ENVIRONMENTS),
    recipient: z.string().max(200),
  })
  .strict();

export async function sendPeppolInvoice(ctx: Ctx, input: z.input<typeof sendPeppolInput>): Promise<Pick<PeppolDelivery, 'status' | 'problem'>> {
  const data = parseInput(sendPeppolInput, input);
  if (ctx.source === 'mcp') throw new ServiceError('forbidden', 'Een factuur via Peppol versturen kan alleen in de app.');
  await requirePermission(ctx, 'sales_invoice.send_peppol');
  const connection = await peppolConnection(ctx);
  limitPeppol(ctx);
  const prepared = await prepare(ctx, connection, data.invoiceId).catch((e: unknown) => {
    throw peppolError(e);
  });
  if (connection.environment !== data.environment || prepared.recipient !== data.recipient) throw new ServiceError('conflict', 'De instellingen of het adres zijn intussen veranderd. Kijk opnieuw na wat er verstuurd wordt.');
  // Before the delivery is stored: making the PDF the first time takes a moment and can fail.
  const file = await getEInvoice(ctx, { id: data.invoiceId, withPdf: true });
  const content = new TextEncoder().encode(file.xml);

  const id = await mutate(ctx, { action: 'sales_invoice.send_peppol', entityType: 'sales_invoice', input: data }, async (tx) => {
    const earlier = await active(tx, ctx, data.invoiceId, connection.environment);
    if (earlier) refuseSecond(earlier.status);
    const document = await storeDocument(tx, ctx, { kind: 'peppol', filename: file.filename, mimeType: 'application/xml', bytes: content });
    const [row] = await tx
      .insert(peppolDeliveries)
      .values({ administrationId: ctx.administrationId, salesInvoiceId: data.invoiceId, provider: connection.provider, environment: connection.environment, sender: connection.participantId, recipient: prepared.recipient, documentId: document.id, createdByUserId: ctx.userId })
      .returning({ id: peppolDeliveries.id });
    return { result: row!.id, entityId: data.invoiceId, summary: { number: prepared.invoice.number, environment: connection.environment } };
  });

  const result = await connection.api.send({ sender: connection.participantId, recipient: prepared.recipient, ...prepared.service, content }).then(
    (s): Result => ({ status: s.status, problem: s.reason, messageId: s.messageId }),
    (e: unknown): Result => {
      const message = e instanceof PeppolProviderError ? e.message : 'Er ging iets mis tijdens het versturen.';
      return { status: e instanceof PeppolProviderError && e.certain ? 'failed' : 'unknown', problem: message };
    },
  );
  try {
    await read(ctx, (tx) => finish(tx, ctx, id, result));
  } catch {
    // It stays "sending" and counts as unknown after a while. Who sent it hears the real result now.
    console.error(`The result of Peppol delivery ${id} was not stored (${result.status})`);
  }
  return { status: result.status, problem: result.problem };
}

interface Result {
  status: DeliveryState['status'] | 'unknown';
  problem: string | null;
  messageId?: string;
}

async function finish(tx: Tx, ctx: Ctx, id: string, { status, problem, messageId }: Result): Promise<void> {
  await tx
    .update(peppolDeliveries)
    .set({ status, problem, updatedAt: new Date(), ...(messageId ? { providerMessageId: messageId } : {}) })
    .where(and(eq(peppolDeliveries.administrationId, ctx.administrationId), eq(peppolDeliveries.id, id), inArray(peppolDeliveries.status, ['sending', 'accepted', 'unknown'])));
}

/** A message that just went out may not be in the lists of the provider yet. */
const ABSENT_AFTER_MS = 15 * 60_000;

type Row = typeof peppolDeliveries.$inferSelect;

/** What became of one that is not over yet; null when there is nothing new. */
async function lookUp(ctx: Ctx, { api }: Connection, row: Row, now: Date): Promise<Result | null> {
  if (row.providerMessageId) {
    const s = await api.delivery(row.providerMessageId);
    return s.status === row.status ? null : { status: s.status, problem: s.reason };
  }
  // Nobody knows whether it arrived: look for the same invoice among everything sent to this address.
  const { bytes } = await readDocument(ctx, row.documentId);
  const own = new TextDecoder().decode(bytes);
  const { messageIds, complete } = await api.sentTo(row.recipient);
  // Not one that belongs to an earlier attempt.
  const known = new Set((await read(ctx, (tx) => tx.select({ id: peppolDeliveries.providerMessageId }).from(peppolDeliveries).where(and(eq(peppolDeliveries.administrationId, ctx.administrationId), eq(peppolDeliveries.salesInvoiceId, row.salesInvoiceId))))).map((r) => r.id));
  let certain = complete;
  for (const id of messageIds) {
    if (known.has(id)) continue;
    const same = isSameEInvoice(own, new TextDecoder().decode(await api.content(id)));
    if (same === null) certain = false;
    if (same) {
      const s = await api.delivery(id);
      return { status: s.status, problem: s.reason, messageId: s.messageId };
    }
  }
  if (certain && now.getTime() - row.createdAt.getTime() > ABSENT_AFTER_MS) return { status: 'failed', problem: 'De factuur is niet aangekomen bij je Peppol-aanbieder. Je kan ze opnieuw versturen.' };
  return row.status === 'unknown' ? null : { status: 'unknown', problem: 'Het versturen werd onderbroken.' };
}

/**
 * Asks the provider about every delivery that is not over, or only about those of one invoice. Returns how many changed.
 * Changes nothing about the invoice, so it is not in the log.
 */
export async function refreshPeppolDeliveries(ctx: Ctx, input: { invoiceId?: string } = {}, now = new Date()): Promise<number> {
  const { invoiceId } = parseInput(z.object({ invoiceId: z.uuid().optional() }).strict(), input);
  await requirePermission(ctx, 'sales_invoice.send_peppol');
  const connection = await peppolConnection(ctx);
  limitPeppol(ctx);
  const rows = await read(ctx, (tx) =>
    tx
      .select()
      .from(peppolDeliveries)
      .where(
        and(
          eq(peppolDeliveries.administrationId, ctx.administrationId),
          eq(peppolDeliveries.provider, connection.provider),
          eq(peppolDeliveries.environment, connection.environment),
          inArray(peppolDeliveries.status, ['sending', 'accepted', 'unknown']),
          invoiceId ? eq(peppolDeliveries.salesInvoiceId, invoiceId) : undefined,
        ),
      )
      .orderBy(peppolDeliveries.id)
      .limit(100),
  );
  let changed = 0;
  const failures: unknown[] = [];
  for (const row of rows) {
    // Still going out in another request.
    if (shownPeppolStatus(row.status, row.createdAt, now) === 'sending') continue;
    let result;
    try {
      result = await lookUp(ctx, connection, row, now);
    } catch (e) {
      // One the provider does not know any more does not keep the others waiting.
      failures.push(e);
      if (failures.filter(isConnectionFailure).length === MAX_FAILURES) break;
      continue;
    }
    if (!result) continue;
    await read(ctx, (tx) => finish(tx, ctx, row.id, result));
    changed += 1;
  }
  if (failures.length > 0) throw peppolError(failures[0]);
  return changed;
}
