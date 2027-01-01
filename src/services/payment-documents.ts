import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { documentRequest } from '@/core/document-request';
import { UPLOAD_EXTENSIONS, detectUploadType } from '@/core/file-type';
import { type InvoiceLanguage } from '@/core/invoice-language';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { administrations, bankTransactions, documents, paymentDocuments, purchaseDocuments } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { sameFiles } from './direct-payments';
import { type DocumentMeta, readDocument, storeDocument } from './documents';
import { MAX_UPLOAD_BYTES } from './upload-limit';
import { mutate, parseInput, read, requirePermission } from './run';
import { inUploadTurn, limitUploads } from './upload-limit';

/**
 * Payments booked straight on a cost account without a document (docs/beslissingen-belgie.md BE73), the same ones as in
 * the yearly check. A file that is added here is proof and nothing else: it gives no purchase draft and no booking, so
 * costs and VAT never count twice and a closed period stays as it was.
 */

const idempotencyKey = z.string().min(1).max(200).optional();

const paymentSchema = z.object({
  id: z.uuid().describe('De banktransactie.'),
  date: z.string(),
  counterpartyName: z.string().nullable(),
  counterpartyIban: z.string().nullable(),
  description: z.string().nullable(),
  accounts: z.array(z.string()).describe('De kostenrekeningen waarop de betaling is geboekt.'),
  amountCents: z.number().int().describe('Wat er betaald is, positief.'),
  deductedVatCents: z.number().int().describe('Btw die bij deze betaling als aftrekbaar is geboekt; 0 als er geen is.'),
  documents: z.array(z.object({ id: z.uuid().describe('De koppeling.'), documentId: z.uuid(), filename: z.string(), addedAt: z.string() })),
  request: z.object({ to: z.string().nullable().describe('Het mailadres van het contact met dit IBAN; null als dat er niet is.'), subject: z.string(), body: z.string() }).describe('Een klare mail om de factuur te vragen. De app verstuurt hem niet.'),
});
export const paymentsWithoutDocumentSchema = z.object({
  /** Of the whole period and not only of this page. */
  count: z.number().int().describe('Betalingen zonder bon in de hele periode.'),
  totalCents: z.number().int().describe('Hun totaal, positief.'),
  documentedCount: z.number().int().describe('Betalingen in de periode waar al een bon bij zit.'),
  items: z.array(paymentSchema),
  nextCursor: z.uuid().nullable(),
});
export type PaymentsWithoutDocument = z.infer<typeof paymentsWithoutDocumentSchema>;
export type PaymentWithoutDocument = PaymentsWithoutDocument['items'][number];

/**
 * Costs without a document of their own are left out: pay, depreciation, taxes and bank costs in Belgium (classes 62
 * to 67), accounts without a VAT code in the Netherlands.
 */
export const needsDocument = (belgian: boolean) => sql`a.type = 'expense' and a.system_role is null and ${belgian ? sql`a.code !~ '^6[2-7]'` : sql`a.default_vat_code_id is not null`}`;

const hasDocument = sql`exists (select 1 from payment_documents p where p.administration_id = t.administration_id and p.bank_transaction_id = t.id)`;

/** The payments `t` in these dates that are booked straight on costs that need a document. */
const bookedAsCosts = (ctx: Ctx, belgian: boolean, from: string, to: string) => sql`
      t.administration_id = ${ctx.administrationId} and t.booking_date between ${from}::date and ${to}::date and t.amount_cents < 0
  and exists (select 1 from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
               where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and ${needsDocument(belgian)})
  and not exists (select 1 from journal_lines l where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and (l.purchase_document_id is not null or l.sales_invoice_id is not null))`;

/** For the yearly check and for the list, so that both always say the same. */
export async function countWithoutDocument(tx: Tx, ctx: Ctx, belgian: boolean, from: string, to: string): Promise<{ count: number; amountCents: number; documented: number }> {
  const r = await tx.execute<{ n: number; amount: string; documented: number }>(sql`
    select count(*) filter (where not d)::int as n, coalesce(-sum(amount_cents) filter (where not d), 0)::text as amount, count(*) filter (where d)::int as documented
      from (select t.amount_cents, ${hasDocument} as d from bank_transactions t where ${bookedAsCosts(ctx, belgian, from, to)}) x`);
  return { count: r.rows[0]?.n ?? 0, amountCents: Number(r.rows[0]?.amount ?? 0), documented: r.rows[0]?.documented ?? 0 };
}

export const listPaymentsWithoutDocumentInput = z
  .object({
    year: z.number().int().min(FIRST_ENTRY_YEAR).max(2999),
    quarter: z.number().int().min(1).max(4).optional(),
    /** The payments that did get a document here, instead of those without. */
    documented: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(50),
    cursor: z.uuid().optional(),
  })
  .strict();

const LAST_DAYS = ['03-31', '06-30', '09-30', '12-31'];

interface Row extends Record<string, unknown> {
  id: string;
  date: string;
  name: string | null;
  iban: string | null;
  description: string | null;
  reference: string | null;
  amount: string;
  vat: string;
  accounts: string[];
  documents: { id: string; documentId: string; filename: string; addedAt: string }[];
  email: string | null;
  language: InvoiceLanguage | null;
}

export async function listPaymentsWithoutDocument(ctx: Ctx, input: z.input<typeof listPaymentsWithoutDocumentInput>): Promise<PaymentsWithoutDocument> {
  const q = parseInput(listPaymentsWithoutDocumentInput, input);
  const from = q.quarter ? `${q.year}-${String(q.quarter * 3 - 2).padStart(2, '0')}-01` : `${q.year}-01-01`;
  const to = `${q.year}-${LAST_DAYS[(q.quarter ?? 4) - 1]}`;
  return read(ctx, async (tx) => {
    const belgian = (await countryOf(tx, ctx.administrationId)) === 'BE';
    const total = await countWithoutDocument(tx, ctx, belgian, from, to);
    const [us] = await tx.select({ name: administrations.name, legalName: administrations.legalName, vatId: administrations.vatId }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const r = await tx.execute<Row>(sql`
      select t.id, t.booking_date::text as date, t.counterparty_name as name, t.counterparty_iban as iban, t.description, t.payment_reference as reference, (-t.amount_cents)::text as amount,
             (select coalesce(sum(l.amount_cents), 0) from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
               where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and a.system_role = 'vat_receivable')::text as vat,
             (select array_agg(distinct a.code || ' ' || a.name) from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
               where l.administration_id = t.administration_id and l.entry_id = t.journal_entry_id and ${needsDocument(belgian)}) as accounts,
             (select coalesce(json_agg(json_build_object('id', p.id, 'documentId', d.id, 'filename', d.original_filename, 'addedAt', p.created_at) order by p.id), '[]')
                from payment_documents p join documents d on d.administration_id = p.administration_id and d.id = p.document_id
               where p.administration_id = t.administration_id and p.bank_transaction_id = t.id) as documents,
             c.email, c.language
        from bank_transactions t
        left join contact_ibans i on i.administration_id = t.administration_id and i.iban = t.counterparty_iban
        left join contacts c on c.administration_id = i.administration_id and c.id = i.contact_id
       where ${bookedAsCosts(ctx, belgian, from, to)} and ${q.documented ? hasDocument : sql`not ${hasDocument}`}
         ${q.cursor ? sql`and (t.booking_date, t.id) < (select s.booking_date, s.id from bank_transactions s where s.administration_id = ${ctx.administrationId} and s.id = ${q.cursor})` : sql``}
       order by t.booking_date desc, t.id desc limit ${q.limit + 1}`);
    const page = r.rows.slice(0, q.limit);
    return {
      count: total.count,
      totalCents: total.amountCents,
      documentedCount: total.documented,
      items: page.map((t) => ({
        id: t.id,
        date: t.date,
        counterpartyName: t.name,
        counterpartyIban: t.iban,
        description: t.description,
        accounts: t.accounts,
        amountCents: Number(t.amount),
        deductedVatCents: Number(t.vat),
        documents: t.documents,
        request: {
          to: t.email,
          ...documentRequest(t.language ?? 'nl', { company: us?.legalName ?? us?.name ?? '', vatId: us?.vatId ?? null, date: t.date, amountCents: Number(t.amount), reference: t.reference ?? t.description }),
        },
      })),
      nextCursor: r.rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  });
}

export const attachPaymentDocumentInput = z.object({ id: z.uuid(), filename: z.string().trim().min(1).max(255), bytes: z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'Kies een bestand.'), idempotencyKey }).strict();

export const attachedPaymentDocumentSchema = z.object({ id: z.uuid(), bankTransactionId: z.uuid(), documentId: z.uuid(), filename: z.string(), alreadyThere: z.boolean().describe('Dit bestand zat al bij deze betaling.') });
export type AttachedPaymentDocument = z.infer<typeof attachedPaymentDocumentSchema>;

/** Keeps a receipt with a payment that is already booked as costs. Books nothing and changes no booking. */
export async function attachPaymentDocument(ctx: Ctx, input: z.input<typeof attachPaymentDocumentInput>): Promise<AttachedPaymentDocument> {
  const { idempotencyKey: key, id, filename, bytes } = parseInput(attachPaymentDocumentInput, input);
  await requirePermission(ctx, 'payment_document.attach');
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new ServiceError('validation', 'Het bestand is groter dan 20 MB.');
  const type = detectUploadType(bytes);
  if (!type) throw new ServiceError('validation', 'Kies een pdf, een foto (jpeg, png, webp of heic) of een e-factuur (UBL, xml).');
  limitUploads(ctx);
  return inUploadTurn(ctx, () =>
    mutate(ctx, { action: 'payment_document.attach', entityType: 'bank_transaction', input: { id, filename, sizeBytes: bytes.byteLength }, idempotencyKey: key }, async (tx) => {
      const [t] = await tx
        .select({ date: bankTransactions.bookingDate })
        .from(bankTransactions)
        .where(and(eq(bankTransactions.administrationId, ctx.administrationId), eq(bankTransactions.id, id)))
        .for('update');
      if (!t) throw notFound('Banktransactie');
      const belgian = (await countryOf(tx, ctx.administrationId)) === 'BE';
      const booked = await tx.execute(sql`select 1 from bank_transactions t where t.id = ${id} and ${bookedAsCosts(ctx, belgian, t.date, t.date)}`);
      if (booked.rows.length === 0) throw new ServiceError('conflict', 'Deze transactie is geen betaling die rechtstreeks als kost is geboekt. Upload de bon bij Inkoop en koppel de transactie eraan.');
      const file = await storeDocument(tx, ctx, { kind: 'purchase', filename: `${filename.replace(/\.[^.]*$/, '') || 'bon'}.${UPLOAD_EXTENSIONS[type]}`, mimeType: type, bytes });
      await refusePurchase(tx, ctx, file.id);
      const mine = { administrationId: ctx.administrationId, bankTransactionId: id, documentId: file.id };
      const [added] = await tx.insert(paymentDocuments).values({ ...mine, createdByUserId: ctx.userId }).onConflictDoNothing().returning({ id: paymentDocuments.id });
      const [row] = added
        ? [added]
        : await tx.select({ id: paymentDocuments.id }).from(paymentDocuments).where(and(eq(paymentDocuments.administrationId, ctx.administrationId), eq(paymentDocuments.bankTransactionId, id), eq(paymentDocuments.documentId, file.id)));
      return { result: { id: row!.id, bankTransactionId: id, documentId: file.id, filename: file.originalFilename, alreadyThere: !added }, entityId: id, summary: { documentId: file.id, filename: file.originalFilename, alreadyThere: !added } };
    }),
  );
}

/** The same file as a purchase document would count the costs twice, so that one has to be dealt with first. */
async function refusePurchase(tx: Tx, ctx: Ctx, documentId: string): Promise<void> {
  const [p] = await tx
    .select({ status: purchaseDocuments.status })
    .from(purchaseDocuments)
    .where(and(eq(purchaseDocuments.administrationId, ctx.administrationId), inArray(purchaseDocuments.documentId, sameFiles(ctx, documentId)), inArray(purchaseDocuments.status, ['draft', 'booked'])))
    .limit(1);
  if (!p) return;
  throw new ServiceError(
    'conflict',
    p.status === 'booked'
      ? 'Dit bestand is al geboekt bij Inkoop, dus de kost staat er nu twee keer in. Boek de bankboeking tegen en koppel de transactie aan dat inkoopstuk.'
      : 'Dit bestand staat als concept bij Inkoop. Verwijder dat concept en voeg de bon dan hier toe. Of boek de bankboeking tegen, boek het concept en koppel de transactie eraan.',
  );
}

export const detachPaymentDocumentInput = z.object({ id: z.uuid() }).strict();

/** Takes the file away from the payment. The file itself stays stored, like every document. */
export async function detachPaymentDocument(ctx: Ctx, input: z.input<typeof detachPaymentDocumentInput>): Promise<{ id: string }> {
  const { id } = parseInput(detachPaymentDocumentInput, input);
  return mutate(ctx, { action: 'payment_document.detach', entityType: 'bank_transaction', input: { id } }, async (tx) => {
    const [row] = await tx
      .delete(paymentDocuments)
      .where(and(eq(paymentDocuments.administrationId, ctx.administrationId), eq(paymentDocuments.id, id)))
      .returning({ transactionId: paymentDocuments.bankTransactionId, documentId: paymentDocuments.documentId });
    if (!row) throw notFound('Bon bij de betaling');
    return { result: { id }, entityId: row.transactionId, summary: { documentId: row.documentId } };
  });
}

/** A file that was added to a payment; `id` is the link. */
export async function readPaymentDocument(ctx: Ctx, id: string): Promise<{ meta: DocumentMeta; bytes: Uint8Array }> {
  const link = parseInput(z.uuid(), id);
  const row = await read(ctx, async (tx) => {
    const [r] = await tx.select({ documentId: documents.id }).from(paymentDocuments).innerJoin(documents, and(eq(documents.administrationId, paymentDocuments.administrationId), eq(documents.id, paymentDocuments.documentId))).where(and(eq(paymentDocuments.administrationId, ctx.administrationId), eq(paymentDocuments.id, link)));
    if (!r) throw notFound('Bon bij de betaling');
    return r;
  });
  return readDocument(ctx, row.documentId);
}
