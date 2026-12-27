import '../../helpers/storage';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mockExtractor, setExtractor } from '../../../src/lib/extraction';
import { bookPurchaseDocument, extractPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../../src/services/purchases';
import { belgianAnswer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { asOwner, createTenant } from '../../helpers/db';
import { scanJpeg, scanPdf, textPdf } from '../../helpers/scans';

// BE47: a pdf or photo is read on this computer first; AI is an extra. Invented invoices.

let A: Awaited<ReturnType<typeof createBelgianTenant>>;
let B: typeof A;
beforeAll(async () => {
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'EXTRACTION_PROVIDER', 'EXTRACTION_MOCK']) vi.stubEnv(k, '');
  [A, B] = [await createBelgianTenant('Lezen A'), await createBelgianTenant('Lezen B')];
  await completeBelgianSeller(A.ctx);
  await completeBelgianSeller(B.ctx);
});
afterEach(() => setExtractor(null));

const invoice = (number: string, vat = '21,00') => [
  'Drukkerij Voorbeeld BV',
  'BTW BE0876543270',
  'Frugal Test',
  'Kanaalweg 1, 3000 Leuven',
  `Factuurnummer: ${number}`,
  'Factuurdatum: 03/03/2026',
  'Totaal excl. btw 100,00',
  `Btw 21% ${vat}`,
  'Totaal incl. btw 121,00 EUR',
];
const upload = (bytes: Uint8Array<ArrayBuffer>, filename = 'factuur.pdf', tenant = A) => uploadPurchaseDocument(tenant.ctx, { filename, bytes });
const rows = async (documentId: string | null) =>
  (await asOwner<{ status: string; model: string; input_tokens: number | null }>('select status, model, input_tokens from extractions where document_id = $1 order by created_at, id', [documentId])).rows;
const hasOcr = spawnSync('tesseract', ['--version']).status === 0;

describe('without a key', () => {
  it('the text of a pdf becomes a complete draft that can be booked', async () => {
    const doc = await upload(textPdf(invoice('L-1')));
    expect(doc).toMatchObject({ status: 'draft', invoiceNumber: 'L-1', invoiceDate: '2026-03-03', totalCents: 12100, vatCents: 2100, customerDetailsOnDocument: true, warnings: [], extraction: { status: 'succeeded', model: 'lokaal', totalCents: 12100, supplier: { vatId: 'BE0876543270' } } });
    expect(doc.lines.map((l) => [l.vatCode, l.amountCents, l.vatCents])).toEqual([['I21', 10000, 2100]]);
    await updatePurchaseDocumentDraft(A.ctx, { id: doc.id, newSupplier: { companyName: 'Drukkerij Voorbeeld BV', vatId: 'BE0876543270', enterpriseNumber: '0876543270', countryCode: 'BE' } });
    expect(await bookPurchaseDocument(A.ctx, { id: doc.id })).toMatchObject({ status: 'booked', openCents: 12100 });
    expect((await upload(textPdf(invoice('L-2')))).contactName).toBe('Drukkerij Voorbeeld BV');
  });

  it('says what is missing, and proposes no VAT that does not add up', async () => {
    const doc = await upload(textPdf(invoice('L-3', '24,00')));
    expect(doc.lines.map((l) => [l.vatCode, l.amountCents])).toEqual([['IGEEN', 12100]]);
    expect(doc.warnings).toContainEqual({ code: 'incomplete_reading', message: 'Niet gevonden op het stuk: de btw. Vul dit zelf in.' });
  });

  it('does not know the suppliers of another administration', async () => {
    const lines = ['Drukkerij Voorbeeld', 'Factuurnummer: L-4', 'Totaal 50,00'];
    expect((await upload(textPdf(lines))).contactName).toBe('Drukkerij Voorbeeld BV');
    expect((await upload(textPdf(lines), 'factuur.pdf', B)).extraction?.supplier?.name).toBeNull();
  });

  // CI installs Tesseract, so there a missing program is a failure and not a skipped test.
  it.skipIf(!hasOcr && !process.env.CI)('a scan and a photo are read with OCR', async () => {
    for (const [bytes, name, number] of [[await scanPdf(invoice('S-10')), 'scan.pdf', 'S-10'], [await scanJpeg(invoice('S-11')), 'foto.jpg', 'S-11']] as const) {
      expect(await upload(bytes, name)).toMatchObject({ invoiceNumber: number, invoiceDate: '2026-03-03', totalCents: 12100, vatCents: 2100, contactName: 'Drukkerij Voorbeeld BV', extraction: { status: 'succeeded', model: 'lokaal' } });
    }
  });
});

describe('the reading in the app of fase 17 next to it (BE49)', () => {
  it('EXTRACTION_PROVIDER=local reads here, also next to a key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
    vi.stubEnv('EXTRACTION_PROVIDER', 'local');
    try {
      const doc = await upload(textPdf(invoice('P-1', '24,00')));
      expect(doc).toMatchObject({ invoiceNumber: 'P-1', extraction: { status: 'succeeded', model: 'lokaal' } });
      expect(doc.warnings.find((w) => w.code === 'incomplete_reading')?.message).not.toMatch(/AI/);
      expect(await rows(doc.documentId)).toHaveLength(1);
    } finally {
      vi.stubEnv('ANTHROPIC_API_KEY', '');
      vi.stubEnv('EXTRACTION_PROVIDER', '');
    }
  });

  it.skipIf(!hasOcr && !process.env.CI)('a scan or photo of a Dutch administration is read with OCR when there is no AI', async () => {
    const dutch = await createTenant('Lezen NL');
    const lines = ['Voorbeeld Hosting B.V.', 'KVK 12345678', 'Btw-id NL000099998B57', 'Factuurnummer: N-1', 'Factuurdatum: 02-03-2026', 'Totaal excl. btw 100,00', 'Btw 21% 21,00', 'Totaal incl. btw 121,00'];
    for (const [bytes, name] of [[await scanJpeg(lines), 'foto.jpg'], [await scanPdf(lines), 'scan.pdf']] as const) {
      expect(await uploadPurchaseDocument(dutch.ctx, { filename: name, bytes })).toMatchObject({ invoiceNumber: 'N-1', totalCents: 12100, vatCents: 2100, extraction: { status: 'succeeded', model: 'lokaal' } });
    }
    // Waited for an AI that is gone.
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
    const waiting = await uploadPurchaseDocument(dutch.ctx, { filename: 'foto.jpg', bytes: await scanJpeg([...lines, 'Bedankt']), extract: false });
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(waiting.extractionStatus).toBe('pending');
    expect(await extractPurchaseDocument(dutch.ctx, { id: waiting.id })).toMatchObject({ invoiceNumber: 'N-1', extraction: { status: 'succeeded', model: 'lokaal' } });
  });
});

describe('with a key', () => {
  it('AI is not asked when the reading here is certain', async () => {
    const extract = vi.fn();
    setExtractor({ model: 'ai', promptVersion: 'test', extract }, { afterLocal: true });
    expect(await upload(textPdf(invoice('K-1')))).toMatchObject({ totalCents: 12100, extraction: { model: 'lokaal' } });
    expect(extract).not.toHaveBeenCalled();
  });

  it('AI fills in what was not found, and both readings are kept', async () => {
    setExtractor(mockExtractor(belgianAnswer({ invoice_number: 'AI-1' })), { afterLocal: true });
    const doc = await upload(textPdf(invoice('K-2', '24,00')));
    expect(doc).toMatchObject({ invoiceNumber: 'AI-1', totalCents: 12100, extraction: { status: 'succeeded', model: 'mock' } });
    expect(await rows(doc.documentId)).toEqual([{ status: 'succeeded', model: 'lokaal', input_tokens: null }, { status: 'succeeded', model: 'mock', input_tokens: 0 }]);
  });

  it('when AI fails, the reading here remains, with the error', async () => {
    setExtractor({ model: 'ai', promptVersion: 'test', extract: () => Promise.reject(new Error('overloaded')) }, { afterLocal: true });
    const doc = await upload(textPdf(invoice('K-3', '24,00')));
    expect(doc).toMatchObject({ invoiceNumber: 'K-3', extraction: { status: 'succeeded', model: 'lokaal' } });
    expect(doc.warnings.find((w) => w.code === 'incomplete_reading')?.message).toMatch(/overloaded/);
  });
});
