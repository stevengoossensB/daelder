import '../../helpers/storage';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Extractor, type ExtractorOutput, setExtractor } from '../../../src/lib/extraction';
import { getReadingBatch, readPurchaseBatch } from '../../../src/services/belgium/purchase-batch';
import { getPurchaseDocument, uploadPurchaseDocument } from '../../../src/services/purchases';
import { belgianAnswer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { createTenant } from '../../helpers/db';
import { textPdf } from '../../helpers/scans';
import { ublBytes } from '../../helpers/ubl';

// BE83: many documents, with a limit on what AI may cost. Invented invoices.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
beforeAll(async () => {
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'EXTRACTION_PROVIDER', 'EXTRACTION_MOCK']) vi.stubEnv(k, '');
  A = await createBelgianTenant('Stapel A');
  await completeBelgianSeller(A.ctx);
});
afterEach(() => setExtractor(null));

/** An AI at 4 and 20 dollars per million: at most 10,000 in and 16,000 out is 36 cents, and it uses 3 cents. */
function ai(options: { model?: string; fail?: boolean; uncounted?: boolean } = {}) {
  const calls: (boolean | undefined)[] = [];
  const e: Extractor = {
    model: options.model ?? 'claude-opus-5-6',
    promptVersion: 'test',
    mostTokens: async () => {
      if (options.uncounted) throw new Error('x');
      return { input: 10_000, output: 16_000 };
    },
    async extract(_input, o): Promise<ExtractorOutput> {
      calls.push(o?.capped);
      if (options.fail) throw new Error('verbinding verbroken');
      return { raw: belgianAnswer({ invoice_number: `AI-${calls.length}` }), model: options.model ?? 'claude-opus-5-6', inputTokens: 5_000, outputTokens: 500 };
    },
  };
  setExtractor(e, { afterLocal: true });
  return calls;
}
let n = 0;
/** Text without a total: the app cannot read all of it, so AI is asked. */
const vague = (t = A) => uploadPurchaseDocument(t.ctx, { filename: `vaag-${++n}.pdf`, bytes: textPdf(['Een stuk', `zonder totaal ${n} ${t.administrationId}`]), extract: 'free' });
const clear = (t = A) =>
  uploadPurchaseDocument(t.ctx, {
    filename: `helder-${++n}.pdf`,
    bytes: textPdf(['Drukkerij Voorbeeld BV', 'BTW BE0876543270', 'Frugal Test', 'Kanaalweg 1, 3000 Leuven', `Factuurnummer: H-${n}`, 'Factuurdatum: 03/03/2026', 'Totaal excl. btw 100,00', 'Btw 21% 21,00', 'Totaal incl. btw 121,00 EUR']),
    extract: 'free',
  });

describe('reading a batch with a limit', () => {
  it('waits with what may cost money, but reads an e-invoice at once', async () => {
    const calls = ai();
    const ubl = await uploadPurchaseDocument(A.ctx, { filename: 'peppol.xml', bytes: ublBytes({ id: 'U-1', buyer: { vatId: null } }), extract: 'free' });
    expect(ubl).toMatchObject({ invoiceNumber: 'U-1', extraction: { status: 'succeeded' } });
    const first = await vague();
    expect(first.extraction).toMatchObject({ status: 'pending' });
    const again = await uploadPurchaseDocument(A.ctx, { filename: 'andere-naam.pdf', bytes: textPdf(['Een stuk', `zonder totaal ${n} ${A.administrationId}`]), extract: 'free' });
    expect(again).toMatchObject({ id: first.id, duplicate: true });
    await vague();
    await clear();
    // Three documents of 6,000 in and 2,000 out or so; the e-invoice is not one of them.
    expect(await getReadingBatch(A.ctx)).toMatchObject({ waiting: 3, available: true, limitBy: 'money', estimatedUsdCents: 18 });
    expect(calls).toEqual([]);
  });

  it('stops before the most a document can cost would pass the limit, and goes on later without reading twice', async () => {
    const calls = ai();
    await expect(readPurchaseBatch(A.ctx, {})).rejects.toThrow('maximum');
    const one = await readPurchaseBatch(A.ctx, { maxUsdCents: 38 });
    // The first costs 3 cents; then 35 is left and the next can cost 36.
    expect(one).toMatchObject({ spentUsdCents: 3, aiDocuments: 1, items: [{ outcome: 'ai', reason: null }, { outcome: 'waiting' }], batch: { waiting: 2 } });
    expect(one.stopped).toContain('0,36 dollar');
    expect(calls).toEqual([true]);
    const two = await readPurchaseBatch(A.ctx, { maxUsdCents: 36, idempotencyKey: 'stapel-2' });
    expect(two.items.map((i) => i.outcome)).toEqual(['ai', 'here']);
    expect(two).toMatchObject({ spentUsdCents: 3, stopped: null, batch: { waiting: 0, estimatedUsdCents: 0 } });
    expect(calls).toHaveLength(2);
    expect((await getPurchaseDocument(A.ctx, two.items[0]!.id)).invoiceNumber).toBe('AI-2');
    expect(await readPurchaseBatch(A.ctx, { maxUsdCents: 36, idempotencyKey: 'stapel-2' })).toMatchObject({ items: [], spentUsdCents: 0 });
  });

  it('counts a failed request at its highest cost, and says why', async () => {
    ai({ fail: true });
    const T = await createBelgianTenant('Stapel B');
    await vague(T);
    await vague(T);
    const r = await readPurchaseBatch(T.ctx, { maxUsdCents: 50 });
    expect(r).toMatchObject({ spentUsdCents: 36, aiDocuments: 1 });
    expect(r.items[1]).toMatchObject({ outcome: 'waiting' });
    expect(r.items[0]!.reason).toBeTruthy();
  });

  it('reads nothing when the cost cannot be known beforehand, and leaves that one out of the next step', async () => {
    const calls = ai({ uncounted: true });
    const T = await createBelgianTenant('Stapel C');
    const d = await vague(T);
    const r = await readPurchaseBatch(T.ctx, { maxUsdCents: 5_000 });
    expect(r).toMatchObject({ spentUsdCents: 0, stopped: null, items: [{ id: d.id, outcome: 'waiting', reason: expect.stringContaining('hoogstens kost') }] });
    expect((await readPurchaseBatch(T.ctx, { maxUsdCents: 5_000, skip: [d.id] })).items).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('limits the number of documents when the price is not known', async () => {
    const calls = ai({ model: 'onbekend-model' });
    const T = await createBelgianTenant('Stapel D');
    await vague(T);
    await vague(T);
    expect(await getReadingBatch(T.ctx)).toMatchObject({ limitBy: 'documents', estimatedUsdCents: null });
    await expect(readPurchaseBatch(T.ctx, { maxUsdCents: 100 })).rejects.toThrow('niet bekend');
    expect(await readPurchaseBatch(T.ctx, { maxDocuments: 1 })).toMatchObject({ spentUsdCents: null, aiDocuments: 1, stopped: expect.stringContaining('aantal'), batch: { waiting: 1 } });
    expect(calls).toHaveLength(1);
  });

  it('refuses a second batch while one runs, and sees only its own administration', async () => {
    ai();
    const T = await createBelgianTenant('Stapel E');
    await vague(T);
    const both = await Promise.allSettled([readPurchaseBatch(T.ctx, { maxUsdCents: 100 }), readPurchaseBatch(T.ctx, { maxUsdCents: 100 })]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const other = await createBelgianTenant('Stapel F');
    await vague(T);
    expect(await getReadingBatch(other.ctx)).toMatchObject({ waiting: 0 });
    expect((await readPurchaseBatch(other.ctx, { maxUsdCents: 100 })).items).toEqual([]);
  });

  it('is only there for a Belgian administration; elsewhere an upload is read as before', async () => {
    const nl = await createTenant('Stapel NL');
    await expect(getReadingBatch(nl.ctx)).rejects.toThrow('Belgische');
    const calls = ai();
    expect((await uploadPurchaseDocument(nl.ctx, { filename: 'bon.pdf', bytes: textPdf(['Een bon', nl.administrationId]), extract: 'free' })).extraction?.status).not.toBe('pending');
    expect(calls).toEqual([undefined]);
  });
});
