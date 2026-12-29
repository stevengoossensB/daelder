import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { type CollectedMail, mailFiles, namesInvoice, readMail, textIsInvoice } from '@/core/collected-mail';
import { mailReceiptDocuments, mailReceipts } from '@/db/schema/public';
import { type Mailbox, MAX_MAIL_BYTES, MailboxError } from '@/lib/mailbox';
import { mailTextPdf } from '@/lib/pdf/mail-text';
import { consume } from '@/lib/rate-limit';
import { type Ctx, ServiceError } from './context';
import { noteMailCheck, openPurchaseMailbox } from './mail-accounts';
import { uploadPurchaseDocument } from './purchases';
import { mutate, parseInput, read, requirePermission } from './run';

/**
 * Collecting purchase invoices from a mailbox (docs/beslissingen-belgie.md BE72). Each attachment becomes a purchase draft, as
 * if it was uploaded; nothing is booked. A mail only moves to the other folder after its drafts are stored here. A mail
 * without an invoice stays where it is, and nothing about it is kept that says what it was.
 */

export const mailReceiptSchema = z.object({
  id: z.uuid(),
  sender: z.string().nullable().describe('De afzender zoals die in de mail staat. Dat is geen bewijs van wie de mail komt.'),
  subject: z.string().nullable(),
  sentAt: z.string().nullable(),
  collectedAt: z.string(),
  readable: z.boolean().describe('False: er kon geen concept van gemaakt worden. De mail staat nog in de map met facturen.'),
  note: z.string().nullable().describe('Wat niet is ingelezen, en waarom.'),
  documents: z.array(z.object({ filename: z.string(), purchaseDocumentId: z.uuid().nullable().describe('Het inkoopstuk (get_purchase_document); null als het concept verwijderd is.'), known: z.boolean().describe('Dit bestand was er al.') })),
});
export type MailReceipt = z.infer<typeof mailReceiptSchema>;

export const collectMailResultSchema = z.object({
  mails: z.number().int().describe('Mails waar nu een of meer concepten uit gekomen zijn.'),
  drafts: z.number().int().describe('Nieuwe concepten.'),
  unreadable: z.number().int().describe('Mails met een bijlage die niet kon worden ingelezen. Ze staan nog in de map.'),
  withoutInvoice: z.number().int().describe('Mails zonder factuur. Ze blijven in de map staan.'),
  more: z.boolean().describe('Er staan nog meer mails klaar voor een volgende keer.'),
});
export type CollectMailResult = z.infer<typeof collectMailResultSchema>;

/** More than this waits for the next time. */
const MAX_PER_ROUND = 50;
/** After this many errors in one round it is more than one mail. */
const MAX_FAILURES = 3;

/** One process serves the app; asking while it is busy waits for the same answer. */
const busy = new Map<string, Promise<CollectMailResult>>();

export async function collectPurchaseMail(ctx: Ctx): Promise<CollectMailResult> {
  await requirePermission(ctx, 'purchase_mail.collect');
  const running = busy.get(ctx.administrationId);
  if (running) return running;
  const round = collectOnce(ctx).finally(() => busy.delete(ctx.administrationId));
  busy.set(ctx.administrationId, round);
  return round;
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const ofUs = (ctx: Ctx) => eq(mailReceipts.administrationId, ctx.administrationId);

async function collectOnce(ctx: Ctx): Promise<CollectMailResult> {
  if (consume('mailCollect', ctx.administrationId)) throw new ServiceError('rate_limited', 'Je hebt dit te vaak achter elkaar geprobeerd. Probeer het later opnieuw.');
  const out: CollectMailResult = { mails: 0, drafts: 0, unreadable: 0, withoutInvoice: 0, more: false };
  let box: Mailbox | null = null;
  try {
    const opened = await openPurchaseMailbox(ctx);
    box = opened.box;
    const refOf = (id: string) => sha256(`${opened.key}\n${id}`);
    const seen = await read(ctx, (tx) => tx.select({ ref: mailReceipts.mailRef, outcome: mailReceipts.outcome }).from(mailReceipts).where(ofUs(ctx)));
    // A mail that was collected but is still in the folder was not moved yet.
    const collected = new Set(seen.filter((r) => r.outcome === 'collected').map((r) => r.ref));
    const leave = new Set(seen.filter((r) => r.outcome !== 'collected').map((r) => r.ref));
    const ids = await box.list({ has: (id) => leave.has(refOf(id)) }, MAX_PER_ROUND + 1);
    out.more = ids.length > MAX_PER_ROUND;
    const failures: unknown[] = [];
    for (const id of ids.slice(0, MAX_PER_ROUND)) {
      const ref = refOf(id);
      try {
        if (!collected.has(ref) && !(await take(ctx, box, id, ref, out))) continue;
        await box.move(id);
        await read(ctx, (tx) => tx.update(mailReceipts).set({ movedAt: new Date() }).where(and(ofUs(ctx), eq(mailReceipts.mailRef, ref))));
      } catch (e) {
        failures.push(e);
        // One mail that does not work does not keep the others waiting. It comes back the next time.
        if ((e instanceof MailboxError && !e.oneMail) || (e instanceof ServiceError && e.code === 'rate_limited') || failures.length === MAX_FAILURES) throw e;
      }
    }
    if (failures.length > 0) throw failures[0];
  } catch (e) {
    const known = e instanceof MailboxError || e instanceof ServiceError;
    await noteMailCheck(ctx, known ? e.message : 'Er ging iets mis bij het ophalen.').catch(() => undefined);
    throw e instanceof MailboxError ? new ServiceError('validation', e.message) : e;
  } finally {
    box?.close();
  }
  await noteMailCheck(ctx, null);
  return out;
}

/** What makes two mails the same one, also after it moved or after the provider wrote it out again. */
const keyOf = (mail: CollectedMail) => sha256(JSON.stringify([mail.messageId, mail.from, mail.subject, mail.sentAt?.getTime() ?? null, sha256(mail.text), mail.parts.map((p) => sha256(p.bytes)).sort()]));

type Stored = typeof mailReceiptDocuments.$inferInsert;

/** Stores what is in one mail. True when it may go to the other folder. */
async function take(ctx: Ctx, box: Mailbox, id: string, ref: string, out: CollectMailResult): Promise<boolean> {
  const raw = await box.raw(id);
  const mail = raw && (await readMail(raw).catch(() => null));
  if (!mail) {
    out.unreadable += 1;
    const note = raw ? 'Deze mail kan Daelder niet lezen.' : `Deze mail is groter dan ${Math.floor(MAX_MAIL_BYTES / 1024 / 1024)} MB.`;
    await remember(ctx, { mailRef: ref, mailKey: ref, outcome: 'unreadable', note }, []);
    return false;
  }
  const mailKey = keyOf(mail);
  const [known] = await read(ctx, (tx) => tx.select({ id: mailReceipts.id, outcome: mailReceipts.outcome }).from(mailReceipts).where(and(ofUs(ctx), eq(mailReceipts.mailKey, mailKey))));
  if (known) {
    // Somebody put it back, or the folder has another address now.
    await read(ctx, (tx) => tx.update(mailReceipts).set({ mailRef: ref }).where(and(ofUs(ctx), eq(mailReceipts.id, known.id))));
    return known.outcome === 'collected';
  }

  const { files, instead, left } = mailFiles(mail.parts);
  const isText = files.length === 0 && textIsInvoice(mail);
  if (files.length === 0 && !isText && !(left.length > 0 && namesInvoice([mail.subject, ...left].join('\n')))) {
    out.withoutInvoice += 1;
    await remember(ctx, { mailRef: ref, mailKey, outcome: 'no_invoice' }, []);
    return false;
  }

  const stored: Omit<Stored, 'administrationId' | 'mailReceiptId'>[] = [];
  const problems: string[] = [];
  const store = async (f: { filename: string; bytes: Uint8Array<ArrayBuffer> }) => {
    try {
      const doc = await uploadPurchaseDocument(ctx, { filename: f.filename, bytes: f.bytes });
      stored.push({ filename: f.filename, purchaseDocumentId: doc.id, known: doc.duplicate });
      return true;
    } catch (e) {
      // What will never work is kept with its reason. Anything else can work the next time, and what was stored is then found again.
      if (!(e instanceof ServiceError) || e.code !== 'validation') throw e;
      problems.push(`${f.filename}: ${e.message}`);
      return false;
    }
  };
  if (isText) await store({ filename: `${(mail.subject ?? 'mail').replace(/[\\/.\s]+/g, ' ').trim().slice(0, 100) || 'mail'}.pdf`, bytes: await mailTextPdf(mail) });
  let unreadXml = false;
  for (const f of files) if (!(await store(f)) && f.type === 'application/xml') unreadXml = true;
  if (unreadXml) for (const f of instead) await store(f);
  if (left.length > 0) problems.push(`Niet ingelezen: ${left.join(', ')}`);

  const ok = stored.length > 0;
  await remember(ctx, { mailRef: ref, mailKey, outcome: ok ? 'collected' : 'unreadable', sender: mail.from, subject: mail.subject, sentAt: mail.sentAt, note: problems.join('\n').slice(0, 2000) || null }, stored);
  if (ok) out.mails += 1;
  else out.unreadable += 1;
  out.drafts += stored.filter((d) => !d.known).length;
  return ok;
}

type Receipt = Omit<typeof mailReceipts.$inferInsert, 'administrationId'>;

async function remember(ctx: Ctx, receipt: Receipt, files: Omit<Stored, 'administrationId' | 'mailReceiptId'>[]): Promise<void> {
  // The log has no subject or address: a mail is somebody's correspondence.
  await mutate(ctx, { action: 'purchase_mail.collect', entityType: 'mail_receipt', input: { mailKey: receipt.mailKey } }, async (tx) => {
    const { administrationId } = ctx;
    const [row] = await tx.insert(mailReceipts).values({ administrationId, ...receipt }).returning({ id: mailReceipts.id });
    if (files.length > 0) await tx.insert(mailReceiptDocuments).values(files.map((f) => ({ administrationId, mailReceiptId: row!.id, ...f })));
    return { result: null, entityId: row!.id, summary: { outcome: receipt.outcome, documents: files.length } };
  });
}

export const listMailReceiptsInput = z.object({ limit: z.number().int().min(1).max(100).default(50), cursor: z.uuid().optional() }).strict();
export const mailReceiptsSchema = z.object({ items: z.array(mailReceiptSchema), nextCursor: z.string().nullable() });

/** The mails with an invoice, newest first. */
export function listMailReceipts(ctx: Ctx, input: z.input<typeof listMailReceiptsInput> = {}): Promise<z.infer<typeof mailReceiptsSchema>> {
  const { limit, cursor } = parseInput(listMailReceiptsInput, input);
  return read(ctx, async (tx) => {
    const rows = await tx
      .select()
      .from(mailReceipts)
      .where(and(ofUs(ctx), inArray(mailReceipts.outcome, ['collected', 'unreadable']), cursor ? lt(mailReceipts.id, cursor) : undefined))
      .orderBy(desc(mailReceipts.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const files = page.length === 0 ? [] : await tx.select().from(mailReceiptDocuments).where(and(eq(mailReceiptDocuments.administrationId, ctx.administrationId), inArray(mailReceiptDocuments.mailReceiptId, page.map((r) => r.id)))).orderBy(mailReceiptDocuments.id);
    return {
      items: page.map((r) => ({
        id: r.id,
        sender: r.sender,
        subject: r.subject,
        sentAt: r.sentAt?.toISOString() ?? null,
        collectedAt: r.createdAt.toISOString(),
        readable: r.outcome === 'collected',
        note: r.note,
        documents: files.filter((f) => f.mailReceiptId === r.id).map((f) => ({ filename: f.filename, purchaseDocumentId: f.purchaseDocumentId, known: f.known })),
      })),
      nextCursor: rows.length > limit ? page.at(-1)!.id : null,
    };
  });
}
