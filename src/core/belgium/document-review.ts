import { z } from 'zod';
import { type Cents } from '../money';
import { type ParsedExtraction, belgianExtractionAnswerSchema, matchSupplier, parseExtraction } from '../purchase';
import { isSameParty } from './ubl';

/**
 * Reading a sample of booked purchase documents again (docs/beslissingen-belgie.md BE43). The AI only reads; this code
 * compares, so a doubt always names two values that differ. Nothing is corrected.
 */

/** The reading for a review also says to whom the document is addressed. */
export const reviewAnswerSchema = belgianExtractionAnswerSchema
  .extend({
    buyer: z
      .object({ name: z.string().nullable().describe('Naam van de geadresseerde zoals op het stuk, null als die er niet op staat.'), vat_id: z.string().nullable().describe('Btw- of ondernemingsnummer van de geadresseerde, zonder spaties.') })
      .strict(),
  })
  .strict();
export const REVIEW_PROMPT_VERSION = 'review-be-2026-12-26';

export interface ReviewReading {
  extraction: ParsedExtraction;
  buyer: { name: string | null; vatId: string | null };
}

export function parseReview(raw: unknown): { ok: true; value: ReviewReading } | { ok: false; error: string } {
  const r = reviewAnswerSchema.safeParse(raw);
  if (!r.success) return { ok: false, error: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
  const { buyer, ...rest } = r.data;
  const parsed = parseExtraction(rest, 'BE');
  return parsed.ok ? { ok: true, value: { extraction: parsed.value, buyer: { name: buyer.name?.trim() || null, vatId: buyer.vat_id?.trim() || null } } } : parsed;
}

export interface BookedDocument {
  supplier: { id: string; companyName: string; vatId: string | null; enterpriseNumber: string | null } | null;
  own: { names: string[]; vatId: string | null; enterpriseNumber: string | null };
  invoiceNumber: string | null;
  invoiceDate: string | null;
  currency: string;
  /** In the currency of the document, negative for a credit note. */
  totalCents: Cents;
  /** Charged VAT in the currency of the document, or null when that is not known. */
  vatCents: Cents | null;
  accounts: string[];
  /** The account this supplier is usually booked on. */
  usualAccount: string | null;
}

export const REVIEW_FIELDS = ['supplier', 'addressee', 'number', 'date', 'total', 'vat', 'account'] as const;
export interface Finding {
  field: (typeof REVIEW_FIELDS)[number];
  document: string | null;
  booked: string | null;
}

const amount = (cents: Cents, currency: string) => {
  const abs = String(Math.abs(cents)).padStart(3, '0');
  return `${cents < 0 ? '-' : ''}${abs.slice(0, -2)}.${abs.slice(-2)} ${currency}`;
};
const plain = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const words = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\./g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !['bvba', 'comm', 'vof', 'the', 'van', 'den'].includes(w));

/** A name is the same company when it shares a telling word: documents shorten and misspell names all the time. */
const sameName = (a: string, b: string) => {
  const other = new Set(words(b));
  return words(a).some((w) => other.has(w)) || plain(a) === plain(b);
};

export function compareWithBooking(b: BookedDocument, r: ReviewReading): Finding[] {
  const e = r.extraction;
  const out: Finding[] = [];
  const add = (field: Finding['field'], document: string | null, booked: string | null) => out.push({ field, document, booked });

  const known = b.supplier !== null && (matchSupplier(e.supplier, [b.supplier]) !== null || (e.supplier.name !== null && sameName(e.supplier.name, b.supplier.companyName)));
  if (!known && (e.supplier.name || e.supplier.vatId)) add('supplier', e.supplier.name ?? e.supplier.vatId, b.supplier?.companyName ?? null);

  const byNumber = isSameParty({ vatId: r.buyer.vatId, enterpriseNumber: r.buyer.vatId?.replace(/\D/g, '') || null }, b.own);
  const buyerName = r.buyer.name;
  if (byNumber === false || (byNumber === null && buyerName !== null && !b.own.names.some((n) => sameName(buyerName, n)))) add('addressee', buyerName ?? r.buyer.vatId, b.own.names[0] ?? null);

  if (e.invoiceNumber && b.invoiceNumber && plain(e.invoiceNumber) !== plain(b.invoiceNumber)) add('number', e.invoiceNumber, b.invoiceNumber);
  if (e.invoiceDate && e.invoiceDate !== b.invoiceDate) add('date', e.invoiceDate, b.invoiceDate);

  const sign = e.documentType === 'credit_note' ? -1 : 1;
  const total = e.totalCents === null ? null : sign * Math.abs(e.totalCents);
  if (total !== null && (total !== b.totalCents || e.currency !== b.currency)) add('total', amount(total, e.currency), amount(b.totalCents, b.currency));
  const vat = sign * Math.abs(e.vatLines.reduce((a, l) => a + l.vatCents, 0));
  if (e.vatTreatment === 'charged' && b.vatCents !== null && e.currency === b.currency && vat !== b.vatCents) add('vat', amount(vat, e.currency), amount(b.vatCents, b.currency));

  if (b.usualAccount && !b.accounts.includes(b.usualAccount)) add('account', b.usualAccount, b.accounts.join(', '));
  return out;
}

/** A small seeded generator (mulberry32): the stored seed gives the same draw again. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function drawSample(ids: readonly string[], size: number, seed: number): string[] {
  const list = [...ids].sort();
  const next = random(seed);
  const n = Math.min(size, list.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(next() * (list.length - i));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list.slice(0, n);
}

/** Dollars per million tokens, from platform.claude.com on 26 December 2026. Another model has no estimate in money. */
export const AI_PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5': { input: 2, output: 10 },
};
/** When nothing was read yet: a page or two, and an answer with some thinking. */
const TYPICAL = { input: 5_000, output: 2_000 };

/** Tokens times whole dollars per million is a whole number of millionths, so rounding up to cents stays exact. */
export function estimateReview(o: { documents: number; model: string; averages: { input: number; output: number } | null }): { inputTokens: number; outputTokens: number; usdCents: number | null } {
  const each = o.averages ?? TYPICAL;
  const [inputTokens, outputTokens] = [each.input * o.documents, each.output * o.documents];
  const price = AI_PRICES[o.model];
  return { inputTokens, outputTokens, usdCents: price ? Math.ceil((inputTokens * price.input + outputTokens * price.output) / 10_000) : null };
}
