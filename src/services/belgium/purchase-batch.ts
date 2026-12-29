import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { estimateReview } from '@/core/belgium/document-review';
import { ReadingBudget, type Refusal, costMicroUsd, hasPrice, toUsdCents } from '@/core/belgium/reading-budget';
import { type Tx } from '@/db/types';
import { type Extractor, extractionConfigured, getExtractor } from '@/lib/extraction';
import { consume } from '@/lib/rate-limit';
import { savedAi } from '../ai-settings';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';
import { getLegalFormProfile } from '../legal-form';
import { type AiGate, AiHeld, extractThroughGate } from '../purchases';
import { mutate, parseInput, read, requirePermission } from '../run';
import { averages } from './document-review';

/**
 * Reading many uploaded documents with a limit on what AI may cost (docs/beslissingen-belgie.md BE83). Uploading keeps the
 * files; reading happens here, in steps, until the limit. What is left keeps waiting for a next time.
 */

const ONLY = 'Lezen met een maximum';
/** Documents per call, so that one request does not take minutes. The caller goes on until nothing is left. */
export const MAX_PER_CALL = 5;

const cents = z.number().int();
export const readingBatchSchema = z.object({
  waiting: z.number().int().describe('Geüploade stukken die nog gelezen moeten worden, zonder e-facturen: die leest de app zelf.'),
  available: z.boolean().describe('false: er is geen AI ingesteld. De app leest dan alles zelf en er zijn geen kosten.'),
  model: z.string(),
  limitBy: z.enum(['money', 'documents']).describe('money: geef max_usd_cents. documents: de prijs is niet bekend of er is een ChatGPT-abonnement; geef max_documents.'),
  estimatedUsdCents: cents.nullable().describe('Schatting in dollarcent als AI elk stuk moet lezen. Wat de app zelf zeker leest, kost niets.'),
});
export type ReadingBatch = z.infer<typeof readingBatchSchema>;

export const batchResultSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      filename: z.string(),
      outcome: z.enum(['ai', 'here', 'failed', 'waiting']).describe('ai: met AI gelezen; here: door de app zelf, gratis; failed: niet gelukt; waiting: nog niet gelezen.'),
      reason: z.string().nullable(),
    }),
  ),
  spentUsdCents: cents.nullable().describe('Naar boven afgerond, met wat een mislukte aanvraag hoogstens kostte; null als de prijs niet bekend is.'),
  aiDocuments: z.number().int().describe('Stukken waarvoor AI is gevraagd.'),
  stopped: z.string().nullable().describe('Waarom het lezen stopte voor alles klaar was; null als dat niet zo is.'),
  batch: readingBatchSchema,
});
export type BatchResult = z.infer<typeof batchResultSchema>;

async function waiting(tx: Tx, ctx: Ctx): Promise<{ id: string; filename: string }[]> {
  const r = await tx.execute<{ id: string; filename: string }>(sql`
    select d.id, f.original_filename as filename
      from purchase_documents d
      join extractions x on x.administration_id = d.administration_id and x.id = d.extraction_id and x.status = 'pending'
      join documents f on f.administration_id = d.administration_id and f.id = d.document_id and f.mime_type <> 'application/xml'
     where d.administration_id = ${ctx.administrationId} and d.status = 'draft'
     order by d.created_at, d.id`);
  return r.rows;
}

/** The AI of this administration, and whether its use has a price the app knows. */
async function reader(ctx: Ctx): Promise<{ extractor: Extractor | null; priced: boolean }> {
  const saved = await savedAi(ctx);
  const extractor = extractionConfigured(saved) ? getExtractor((await getLegalFormProfile(ctx)).words.buyer, 'BE', saved) : null;
  return { extractor, priced: !!extractor?.mostTokens && hasPrice(extractor.model) };
}

export async function getReadingBatch(ctx: Ctx): Promise<ReadingBatch> {
  const { extractor, priced } = await reader(ctx);
  return read(ctx, async (tx) => {
    await requireCountry(tx, ctx, 'BE', ONLY);
    const count = (await waiting(tx, ctx)).length;
    const estimate = extractor && priced && count > 0 ? estimateReview({ documents: count, model: extractor.model, averages: await averages(tx, ctx, extractor.model) }).usdCents : null;
    return { waiting: count, available: extractor !== null, model: extractor?.model ?? 'lokaal', limitBy: priced || !extractor ? 'money' as const : 'documents' as const, estimatedUsdCents: extractor && priced ? (estimate ?? 0) : null };
  });
}

export const readPurchaseBatchInput = z
  .object({
    maxUsdCents: z.number().int().min(0).max(100_000).optional().describe('Hoogstens te besteden, in dollarcent.'),
    maxDocuments: z.number().int().min(0).max(1000).optional().describe('Hoogstens zoveel stukken met AI lezen; alleen als de prijs niet bekend is.'),
    /** Documents to leave out: they were tried in an earlier step. */
    skip: z.array(z.uuid()).max(1000).default([]),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

const heldText = (r: Refusal): string =>
  r.reason === 'money' ? `Het maximum is bereikt: dit stuk kan tot ${(r.needsUsdCents / 100).toFixed(2).replace('.', ',')} dollar kosten.` : 'Het maximum aantal stukken is bereikt.';

/** One batch per administration at a time: two of them would each have a limit of their own. One process serves the app. */
const running = new Set<string>();

export async function readPurchaseBatch(ctx: Ctx, input: z.input<typeof readPurchaseBatchInput>): Promise<BatchResult> {
  const { idempotencyKey, skip, ...limit } = parseInput(readPurchaseBatchInput, input);
  await requirePermission(ctx, 'purchase_batch.read');
  await read(ctx, (tx) => requireCountry(tx, ctx, 'BE', ONLY));
  const { extractor, priced } = await reader(ctx);
  if (extractor && priced && limit.maxUsdCents === undefined) throw new ServiceError('validation', 'Geef het maximum dat het lezen mag kosten.');
  if (extractor && !priced && limit.maxDocuments === undefined) throw new ServiceError('validation', 'De prijs van dit model is niet bekend. Geef hoeveel stukken AI hoogstens mag lezen.');
  if (running.has(ctx.administrationId)) throw new ServiceError('conflict', 'Er worden al stukken gelezen. Wacht tot dat klaar is.');
  running.add(ctx.administrationId);
  try {
    let fresh = false;
    await mutate(ctx, { action: 'purchase_batch.read', entityType: 'purchase_document', input: { ...limit, skip }, idempotencyKey }, async () => {
      fresh = true;
      return { result: { started: true }, summary: limit };
    });
    // The same key again reads and pays nothing.
    if (!fresh) return { items: [], spentUsdCents: priced ? 0 : null, aiDocuments: 0, stopped: null, batch: await getReadingBatch(ctx) };

    const budget = new ReadingBudget(priced ? { maxUsdCents: limit.maxUsdCents! } : { maxDocuments: limit.maxDocuments ?? 0 });
    const skipped = new Set(skip);
    const list = (await read(ctx, (tx) => waiting(tx, ctx))).filter((d) => !skipped.has(d.id)).slice(0, MAX_PER_CALL);
    const items: BatchResult['items'] = [];
    let stopped: string | null = null;
    let aiDocuments = 0;
    for (const d of list) {
      let asked = false;
      let held: string | null = null;
      const hold = (why: string, all: boolean): never => {
        held = why;
        if (all) stopped = why;
        throw new AiHeld(why);
      };
      const gate: AiGate = async (ai, file) => {
        const tokens = priced
          ? await ai.mostTokens!(file).catch(() => hold('De AI-aanbieder kon niet zeggen hoeveel dit stuk hoogstens kost. Daarom is het niet gelezen.', false))
          : null;
        const most = tokens ? costMicroUsd(ai.model, tokens) : 0;
        const refused = budget.reserve(most);
        // A smaller document may still fit, but with money left over the same choice comes back at once; so the batch stops here.
        if (refused) return hold(heldText(refused), true);
        let actual: number | null = priced ? null : 0;
        try {
          if (consume('extractionHour', ctx.administrationId) || consume('extractionDay', ctx.administrationId)) {
            actual = 0;
            return hold('Er zijn te veel stukken achter elkaar gelezen. Ga later verder.', true);
          }
          asked = true;
          aiDocuments++;
          const answer = await ai.extract(file, { capped: true });
          if (priced && answer.inputTokens !== null && answer.outputTokens !== null) actual = costMicroUsd(ai.model, { input: answer.inputTokens, output: answer.outputTokens });
          return answer;
        } finally {
          budget.settle(most, actual);
        }
      };
      const doc = await extractThroughGate(ctx, d.id, gate);
      const failed = doc.extraction?.status === 'failed';
      const outcome = held ? 'waiting' : failed ? 'failed' : asked && doc.extraction?.model !== 'lokaal' ? 'ai' : 'here';
      const reason = held ?? (failed ? (doc.extraction?.error ?? 'Uitlezen mislukt.') : asked && outcome === 'here' ? 'AI gaf geen bruikbaar antwoord; dit is wat de app zelf las.' : null);
      items.push({ id: d.id, filename: d.filename, outcome, reason });
      if (stopped) break;
    }
    return { items, spentUsdCents: priced ? toUsdCents(budget.spentMicroUsd) : null, aiDocuments, stopped, batch: await getReadingBatch(ctx) };
  } finally {
    running.delete(ctx.administrationId);
  }
}
