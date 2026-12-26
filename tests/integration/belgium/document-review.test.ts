import '../../helpers/storage';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setExtractor } from '../../../src/lib/extraction';
import { listDocumentReviews, startDocumentReview } from '../../../src/services/belgium/document-review';
import { bookPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../../src/services/purchases';
import { belgianAnswer, bookedPurchase, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../../helpers/db';
import { extractorAnswers, extractorFails, pdfBytes } from '../../helpers/purchases';

// BE43: a second reading of booked documents. The extractor is mocked; the documents are invented.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const second = (over: object = {}) => ({ ...belgianAnswer(), buyer: { name: null, vat_id: null }, ...over });

beforeAll(async () => {
  A = await createBelgianTenant('Steekproef A');
  B = await createBelgianTenant('Steekproef B');
});
afterAll(() => setExtractor(null));

describe('sample of purchase documents', () => {
  it('is off without a key', async () => {
    setExtractor(null);
    vi.stubEnv('EXTRACTION_MOCK', '');
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubEnv('EXTRACTION_PROVIDER', 'openai');
    try {
      await expect(startDocumentReview(A.ctx, { year: 2026, sampleSize: 5 })).rejects.toThrow('geen sleutel');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('shows the size before it starts, keeps the sample and changes no booking', async () => {
    extractorAnswers(belgianAnswer());
    await expect(startDocumentReview(A.ctx, { year: 2026, sampleSize: 5 })).rejects.toThrow('geen geboekte inkoopstukken');
    const doc = await uploadPurchaseDocument(A.ctx, { filename: 'hosting.pdf', bytes: pdfBytes('steekproef') });
    await updatePurchaseDocumentDraft(A.ctx, { id: doc.id, newSupplier: { companyName: 'Voorbeeld Hosting', vatId: 'BE0123456749' }, lines: [{ description: 'Hosting', ledgerAccountId: await accountId(A.administrationId, '612400'), vatCodeId: await vatCodeId(A.administrationId, 'I21'), amountCents: 10_000 }] });
    await bookPurchaseDocument(A.ctx, { id: doc.id });
    // An e-invoice was read without AI and is not in the sample.
    await bookedPurchase(A.ctx, { number: 'UBL-1', date: '2026-03-01', accountCode: '612300', amountCents: 100 });
    const before = await getPurchaseDocument(A.ctx, doc.id);
    expect(await listDocumentReviews(A.ctx, { year: 2026 })).toMatchObject({ available: true, universeSize: 1, estimates: [{ sampleSize: 1 }], reviews: [] });

    extractorAnswers(second());
    const first = await startDocumentReview(A.ctx, { year: 2026, sampleSize: 5, idempotencyKey: 'r1' });
    expect(first.reviews).toMatchObject([{ universeSize: 1, sampleSize: 1, items: [{ purchaseDocumentId: doc.id, status: 'ok', findings: [] }] }]);
    extractorFails('mag niet nog eens lezen');
    expect((await startDocumentReview(A.ctx, { year: 2026, sampleSize: 5, idempotencyKey: 'r1' })).reviews).toHaveLength(1);

    extractorAnswers(second({ total_amount: '1210.00', buyer: { name: 'Iemand Anders NV', vat_id: null } }));
    const doubt = (await startDocumentReview(A.ctx, { year: 2026, sampleSize: 1 })).reviews[0]!;
    expect(doubt.items[0]).toMatchObject({ status: 'doubt', findings: [{ field: 'addressee', document: 'Iemand Anders NV' }, { field: 'total', document: '1210.00 EUR', booked: '121.00 EUR' }] });

    extractorFails('Het model weigerde dit stuk uit te lezen.');
    const failed = await startDocumentReview(A.ctx, { year: 2026, sampleSize: 1 });
    expect(failed.reviews.map((r) => r.items[0]!.status)).toEqual(['unreadable', 'doubt', 'ok']);
    expect(failed.reviews[0]!.items[0]!.error).toContain('weigerde');
    expect(await getPurchaseDocument(A.ctx, doc.id)).toEqual(before);
  });

  it('stays within one administration', async () => {
    expect((await listDocumentReviews(B.ctx, { year: 2026 })).reviews).toEqual([]);
    const { rows } = await asOwner<{ id: string; document: string }>('select document_review_id as id, purchase_document_id as document from document_review_items where administration_id = $1 limit 1', [A.administrationId]);
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      expect((await c.query('select * from document_reviews')).rows).toEqual([]);
      await expect(c.query(`insert into document_reviews (administration_id, fiscal_year, model, prompt_version, seed, universe_size, sample_size, created_by_user_id) values ($1, 2026, 'x', 'x', 1, 1, 1, $2)`, [A.administrationId, A.userId])).rejects.toThrow(/row-level security/);
    });
    await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      expect((await c.query('select * from document_review_items')).rows).toEqual([]);
      expect((await c.query(`update document_review_items set status = 'ok'`)).rowCount).toBe(0);
      await expect(c.query(`insert into document_review_items (administration_id, document_review_id, purchase_document_id) values ($1, $2, $3)`, [A.administrationId, rows[0]!.id, rows[0]!.document])).rejects.toThrow(/row-level security/);
    });
  });
});
