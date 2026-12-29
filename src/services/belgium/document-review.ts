import { randomInt } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type BookedDocument, type Finding, REVIEW_FIELDS, compareWithBooking, drawSample, estimateReview, parseReview } from '@/core/belgium/document-review';
import { UBL_MODEL } from '@/core/belgium/ubl';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { administrations, documentReviewItems, documentReviews } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { extractionConfigured, getReviewExtractor } from '@/lib/extraction';
import { prepareForExtraction } from '@/lib/images';
import { consume } from '@/lib/rate-limit';
import { savedAi } from '../ai-settings';
import { requireCountry } from '../country';
import { type Ctx, ServiceError } from '../context';
import { readDocument } from '../documents';
import { getLegalFormProfile } from '../legal-form';
import { mutate, parseInput, read, requirePermission } from '../run';

/**
 * A second reading of a random sample of booked purchase documents (docs/beslissingen-belgie.md BE43). It uses the
 * extraction provider that is already set, costs money, and only stores findings: no booking changes.
 */

const ONLY = 'De steekproef van inkoopstukken';
export const MAX_REVIEW_SAMPLE = 20;
/** Documents read at the same time. */
const AT_ONCE = 4;
const NO_KEY = 'Er is geen sleutel voor een AI-aanbieder ingesteld (zie Instellingen, AI-instellingen). De steekproef staat dan uit.';

const findingSchema = z.object({ field: z.enum(REVIEW_FIELDS), document: z.string().nullable(), booked: z.string().nullable() });
export const documentReviewsSchema = z.object({
  year: z.number().int(),
  available: z.boolean().describe('false: er is geen sleutel voor een AI-aanbieder.'),
  model: z.string(),
  universeSize: z.number().int().describe('Geboekte inkoopstukken met een pdf of foto in dit jaar.'),
  maxSample: z.number().int(),
  /** Per document, to multiply with the sample. */
  estimates: z.array(z.object({ sampleSize: z.number().int(), inputTokens: z.number().int(), outputTokens: z.number().int(), usdCents: z.number().int().nullable().describe('Schatting in dollarcent; null als de prijs van het model niet bekend is, of als het stuk via een ChatGPT-abonnement wordt gelezen.') })),
  reviews: z.array(
    z.object({
      id: z.uuid(),
      createdAt: z.string(),
      model: z.string(),
      seed: z.number().int(),
      universeSize: z.number().int(),
      sampleSize: z.number().int(),
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
      items: z.array(
        z.object({
          purchaseDocumentId: z.uuid(),
          supplier: z.string().nullable(),
          invoiceNumber: z.string().nullable(),
          invoiceDate: z.string().nullable(),
          status: z.enum(['pending', 'ok', 'doubt', 'unreadable']),
          findings: z.array(findingSchema),
          error: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type DocumentReviews = z.infer<typeof documentReviewsSchema>;

const yearInput = z.object({ year: z.number().int().min(FIRST_ENTRY_YEAR).max(2099) }).strict();
const SAMPLES = [5, 10, MAX_REVIEW_SAMPLE];

/** Booked documents of the year with a file that AI can read; an e-invoice was read without AI. */
async function universe(tx: Tx, ctx: Ctx, year: number): Promise<{ id: string; file: string }[]> {
  const r = await tx.execute<{ id: string; file: string }>(sql`
    select d.id, coalesce(x.document_id, d.document_id) as file
      from purchase_documents d left join extractions x on x.administration_id = d.administration_id and x.id = d.extraction_id
     where d.administration_id = ${ctx.administrationId} and d.status = 'booked' and not d.is_imported and d.document_id is not null
       and coalesce(x.model, '') <> ${UBL_MODEL} and d.invoice_date between ${`${year}-01-01`}::date and ${`${year}-12-31`}::date
     order by d.id`);
  return r.rows;
}

export async function averages(tx: Tx, ctx: Ctx, model: string): Promise<{ input: number; output: number } | null> {
  const r = await tx.execute<{ input: number | null; output: number | null }>(sql`
    select ceil(avg(input_tokens))::int as input, ceil(avg(output_tokens))::int as output from extractions
     where administration_id = ${ctx.administrationId} and model like ${`${model}%`} and input_tokens > 0 and output_tokens > 0`);
  const { input, output } = r.rows[0]!;
  return input && output ? { input, output } : null;
}

export async function listDocumentReviews(ctx: Ctx, input: z.input<typeof yearInput>): Promise<DocumentReviews> {
  const { year } = parseInput(yearInput, input);
  const saved = await savedAi(ctx);
  const model = getReviewExtractor((await getLegalFormProfile(ctx)).words.buyer, saved).model;
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const universeSize = (await universe(tx, ctx, year)).length;
    const average = await averages(tx, ctx, model);
    const reviews = await tx.select().from(documentReviews).where(and(eq(documentReviews.administrationId, ctx.administrationId), eq(documentReviews.fiscalYear, year))).orderBy(sql`${documentReviews.id} desc`);
    const items = await tx.execute<{ review: string; document: string; status: 'pending' | 'ok' | 'doubt' | 'unreadable'; findings: Finding[]; error: string | null; input: number | null; output: number | null; supplier: string | null; number: string | null; date: string | null }>(sql`
      select i.document_review_id as review, i.purchase_document_id as document, i.status, i.findings, i.error, i.input_tokens as input, i.output_tokens as output, c.company_name as supplier, d.invoice_number as number, d.invoice_date::text as date
        from document_review_items i
        join document_reviews r on r.administration_id = i.administration_id and r.id = i.document_review_id and r.fiscal_year = ${year}
        join purchase_documents d on d.administration_id = i.administration_id and d.id = i.purchase_document_id
        left join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
       where i.administration_id = ${ctx.administrationId} order by d.invoice_date, d.id`);
    return {
      year,
      available: extractionConfigured(saved),
      model,
      universeSize,
      maxSample: MAX_REVIEW_SAMPLE,
      estimates: [...new Set(SAMPLES.map((n) => Math.min(n, universeSize)))].filter((n) => n > 0).map((sampleSize) => ({ sampleSize, ...estimateReview({ documents: sampleSize, model, averages: average }), ...(saved?.chatGpt ? { usdCents: null } : {}) })),
      reviews: reviews.map((r) => {
        const own = items.rows.filter((i) => i.review === r.id);
        const sum = (k: 'input' | 'output') => own.reduce((a, i) => a + (i[k] ?? 0), 0);
        return {
          id: r.id,
          createdAt: r.createdAt.toISOString(),
          model: r.model,
          seed: r.seed,
          universeSize: r.universeSize,
          sampleSize: r.sampleSize,
          inputTokens: sum('input'),
          outputTokens: sum('output'),
          items: own.map((i) => ({ purchaseDocumentId: i.document, supplier: i.supplier, invoiceNumber: i.number, invoiceDate: i.date, status: i.status, findings: i.findings, error: i.error })),
        };
      }),
    };
  });
}

/** What is in the books now for one document. */
async function bookedDocument(tx: Tx, ctx: Ctx, id: string, own: BookedDocument['own']): Promise<BookedDocument> {
  const adm = ctx.administrationId;
  const r = await tx.execute<{ contact: string | null; name: string | null; vat_id: string | null; enterprise: string | null; usual: string | null; number: string | null; date: string | null; currency: string; total: string; vat: string }>(sql`
    select c.id as contact, c.company_name as name, c.vat_id, c.enterprise_number as enterprise, a.code || ' ' || a.name as usual, d.invoice_number as number, d.invoice_date::text as date, d.currency,
           coalesce(d.total_foreign_cents, d.total_cents)::text as total, d.vat_cents::text as vat
      from purchase_documents d
      left join contacts c on c.administration_id = d.administration_id and c.id = d.contact_id
      left join ledger_accounts a on a.administration_id = c.administration_id and a.id = c.default_expense_account_id
     where d.administration_id = ${adm} and d.id = ${id}`);
  const accounts = await tx.execute<{ label: string }>(sql`
    select distinct a.code || ' ' || a.name as label from purchase_document_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
     where l.administration_id = ${adm} and l.purchase_document_id = ${id} order by 1`);
  const d = r.rows[0]!;
  return {
    supplier: d.contact ? { id: d.contact, companyName: d.name!, vatId: d.vat_id, enterpriseNumber: d.enterprise } : null,
    own,
    invoiceNumber: d.number,
    invoiceDate: d.date,
    currency: d.currency,
    totalCents: Number(d.total),
    // The VAT of a foreign document is stored in euro only.
    vatCents: d.currency === 'EUR' ? Number(d.vat) : null,
    accounts: accounts.rows.map((a) => a.label),
    usualAccount: d.usual,
  };
}

export const startDocumentReviewInput = z.object({ year: yearInput.shape.year, sampleSize: z.number().int().min(1).max(MAX_REVIEW_SAMPLE), idempotencyKey: z.string().min(1).max(200).optional() }).strict();

export async function startDocumentReview(ctx: Ctx, input: z.input<typeof startDocumentReviewInput>): Promise<DocumentReviews> {
  const { year, sampleSize, idempotencyKey } = parseInput(startDocumentReviewInput, input);
  await requirePermission(ctx, 'document_review.start');
  const saved = await savedAi(ctx);
  if (!extractionConfigured(saved)) throw new ServiceError('validation', NO_KEY);
  const extractor = getReviewExtractor((await getLegalFormProfile(ctx)).words.buyer, saved);
  let fresh = false;
  const reviewId = await mutate<string>(ctx, { action: 'document_review.start', entityType: 'document_review', input: { year, sampleSize }, idempotencyKey }, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const all = await universe(tx, ctx, year);
    if (all.length === 0) throw new ServiceError('validation', `Er zijn in ${year} geen geboekte inkoopstukken met een pdf of foto.`);
    const seed = randomInt(2 ** 32);
    const sample = drawSample(all.map((d) => d.id), sampleSize, seed);
    const [row] = await tx.insert(documentReviews).values({ administrationId: ctx.administrationId, fiscalYear: year, model: extractor.model, promptVersion: extractor.promptVersion, seed, universeSize: all.length, sampleSize: sample.length, createdByUserId: ctx.userId }).returning({ id: documentReviews.id });
    await tx.insert(documentReviewItems).values(sample.map((id) => ({ administrationId: ctx.administrationId, documentReviewId: row!.id, purchaseDocumentId: id })));
    fresh = true;
    return { result: row!.id, entityId: row!.id, summary: { universe: all.length, sample: sample.length } };
  });
  // The same key again shows the stored result and pays nothing.
  if (!fresh) return listDocumentReviews(ctx, { year });

  const { files, own } = await read(ctx, async (tx) => {
    const chosen = await tx.select({ id: documentReviewItems.purchaseDocumentId }).from(documentReviewItems).where(and(eq(documentReviewItems.administrationId, ctx.administrationId), eq(documentReviewItems.documentReviewId, reviewId)));
    const [a] = await tx.select({ name: administrations.name, legalName: administrations.legalName, vatId: administrations.vatId, enterpriseNumber: administrations.enterpriseNumber }).from(administrations).where(eq(administrations.id, ctx.administrationId));
    const wanted = new Set(chosen.map((c) => c.id));
    return { files: (await universe(tx, ctx, year)).filter((d) => wanted.has(d.id)), own: { names: [a!.legalName, a!.name].filter((n): n is string => !!n), vatId: a!.vatId, enterpriseNumber: a!.enterpriseNumber } };
  });

  const one = async (d: { id: string; file: string }) => {
    let status: 'ok' | 'doubt' | 'unreadable' = 'unreadable';
    let findings: Finding[] = [];
    let error: string | null = null;
    let tokens: { input: number | null; output: number | null } = { input: null, output: null };
    try {
      if (consume('extractionHour', ctx.administrationId) || consume('extractionDay', ctx.administrationId)) throw new ServiceError('rate_limited', 'Er zijn te veel stukken achter elkaar uitgelezen.');
      const file = await readDocument(ctx, d.file);
      const answer = await extractor.extract(await prepareForExtraction(file.bytes, file.meta.mimeType));
      tokens = { input: answer.inputTokens, output: answer.outputTokens };
      const reading = parseReview(answer.raw);
      if (!reading.ok) throw new Error(`Antwoord voldoet niet aan het schema: ${reading.error}`);
      findings = compareWithBooking(await read(ctx, (tx) => bookedDocument(tx, ctx, d.id, own)), reading.value);
      status = findings.length ? 'doubt' : 'ok';
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
    }
    // Each result is stored at once: what was paid for stays, also when a later document fails.
    await mutate(ctx, { action: 'document_review.result', entityType: 'purchase_document', input: { reviewId, id: d.id } }, async (tx) => {
      await tx
        .update(documentReviewItems)
        .set({ status, findings, error, inputTokens: tokens.input, outputTokens: tokens.output })
        .where(and(eq(documentReviewItems.administrationId, ctx.administrationId), eq(documentReviewItems.documentReviewId, reviewId), eq(documentReviewItems.purchaseDocumentId, d.id)));
      return { result: null, entityId: d.id, summary: { status } };
    });
  };
  const queue = [...files];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let d = queue.shift(); d; d = queue.shift()) await one(d);
    }),
  );
  return listDocumentReviews(ctx, { year });
}
