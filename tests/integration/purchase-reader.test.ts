import '../helpers/storage';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setExtractor } from '../../src/lib/extraction';
import { pdfTextItems } from '../../src/lib/pdf-text';
import { getDocument } from '../../src/services/documents';
import { READER_VERSION } from '../../src/services/purchase-reader';
import { bookPurchaseDocument, extractPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { inTurn } from '../../src/db/turns';
import { accountId, asOwner, createTenant } from '../helpers/db';
import { startFakeAiApi } from '../helpers/fake-ai-api';
import { invoiceText, pdfBytes, textPdf, ublInvoice } from '../helpers/purchases';

// Reading documents in the app itself (fase 17): real pdf and xml bytes, no AI set up unless a test says so.

let api: Awaited<ReturnType<typeof startFakeAiApi>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array<number>(20).fill(1)]);

beforeAll(async () => {
  api = await startFakeAiApi();
  A = await createTenant('Zelf lezen A');
  B = await createTenant('Zelf lezen B');
});
afterAll(() => api.close());
beforeEach(() => {
  setExtractor(null);
  api.requests.length = 0;
  vi.stubEnv('ANTHROPIC_BASE_URL', api.url);
});
afterEach(() => vi.unstubAllEnvs());

const upload = (bytes: Uint8Array<ArrayBuffer>, filename = 'factuur.pdf', ctx = A.ctx) => uploadPurchaseDocument(ctx, { filename, bytes });
const entries = async (administrationId: string) => Number((await asOwner<{ n: string }>('select count(*) n from journal_entries where administration_id = $1', [administrationId])).rows[0]!.n);

describe('a pdf with text', () => {
  it('becomes a proposal, books nothing, and says who read it', async () => {
    const before = await entries(A.administrationId);
    const doc = await upload(textPdf(invoiceText('F-1')));
    expect(doc).toMatchObject({
      status: 'draft', extractionStatus: 'succeeded', invoiceNumber: 'F-1', invoiceDate: '2026-03-02', dueDate: '2026-03-16', totalCents: 12100, contactId: null, warnings: [],
      extraction: { model: 'daelder-pdf', totalCents: 12100, supplier: { name: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', kvkNumber: '12345678', countryCode: 'NL' } },
      lines: [{ vatCode: 'I21', amountCents: 10000, vatCents: 2100 }],
    });
    const { rows } = await asOwner('select prompt_version, input_tokens, output_tokens from extractions where id = $1', [doc.extraction!.id]);
    expect(rows).toEqual([{ prompt_version: READER_VERSION, input_tokens: null, output_tokens: null }]);
    expect(await entries(A.administrationId)).toBe(before);
  });

  it('the second invoice of a supplier gets the supplier and the category of the first', async () => {
    const first = await upload(textPdf(invoiceText('T-1', 'Voorbeeld Telecom B.V.', 'NL000088887B01')));
    const account = await accountId(A.administrationId, '4300');
    await updatePurchaseDocumentDraft(A.ctx, {
      id: first.id,
      newSupplier: { companyName: 'Voorbeeld Telecom', vatId: 'NL000088887B01' },
      lines: first.lines.map((l) => ({ description: l.description, ledgerAccountId: account, vatCodeId: l.vatCodeId, amountCents: l.amountCents!, vatCents: l.vatCents })),
    });
    await bookPurchaseDocument(A.ctx, { id: first.id });
    const second = await upload(textPdf(invoiceText('T-2', 'Voorbeeld Telecom B.V.', 'NL000088887B01')));
    expect(second).toMatchObject({ contactName: 'Voorbeeld Telecom', lines: [{ ledgerAccountId: account, vatCode: 'I21' }] });
    // The contact also counts by name, without a VAT id on the document, but only in the own administration.
    const plain = 'Voorbeeld Telecom\nFactuur T-3\nTotaal   10,00';
    expect(await upload(textPdf(plain))).toMatchObject({ contactName: 'Voorbeeld Telecom' });
    expect((await upload(textPdf(plain), 'factuur.pdf', B.ctx)).extraction!.supplier!.name).toBeNull();
  });

  it('an uncertain total stays open: the rest is filled in, and it cannot be booked like that', async () => {
    const doc = await upload(textPdf('Voorbeeld Hosting B.V.\nFactuur 77\nFactuurdatum 02-03-2026\nTotaal incl. btw   121,00\nTe betalen   100,00'));
    expect(doc).toMatchObject({ extractionStatus: 'succeeded', invoiceNumber: '77', invoiceDate: '2026-03-02', extraction: { totalCents: null }, lines: [{ amountCents: 0 }] });
    await updatePurchaseDocumentDraft(A.ctx, { id: doc.id, newSupplier: { companyName: 'Voorbeeld Open' } });
    await expect(bookPurchaseDocument(A.ctx, { id: doc.id })).rejects.toMatchObject({ code: 'validation' });
  });

  it('goes to the AI when one is set up', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
    api.replies({ type: 'error', error: { type: 'authentication_error', message: 'test' } }, 401);
    expect((await upload(textPdf(invoiceText('F-2')))).extractionStatus).toBe('failed');
    expect(api.requests).toHaveLength(1);
  });
});

describe('what the app cannot read is not a failure', () => {
  it.each([['a photo', PNG], ['a pdf without text', textPdf('')], ['a pdf without an invoice', textPdf('Beste klant,')], ['a damaged pdf', pdfBytes()]])('%s is kept, without an extraction', async (_, bytes) => {
    const doc = await upload(bytes);
    expect(doc).toMatchObject({ status: 'draft', extractionStatus: null, extraction: null, lines: [], warnings: [] });
    expect((await getDocument(A.ctx, doc.documentId!)).sizeBytes).toBe(bytes.byteLength);
  });

  it('nor is it sent anywhere when reading in the app is chosen next to a key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
    vi.stubEnv('EXTRACTION_PROVIDER', 'local');
    expect((await upload(textPdf(invoiceText('F-3')))).extraction).toMatchObject({ model: 'daelder-pdf' });
    expect((await upload(Uint8Array.from([...PNG, 2]))).extraction).toBeNull();
    expect(api.requests).toEqual([]);
  });
});

describe('an e-invoice', () => {
  it('is read from its fields, and shows the pdf inside it', async () => {
    const pdf = textPdf(invoiceText('U-1'));
    const doc = await upload(ublInvoice('U-1', { pdf }), 'factuur.xml');
    expect(doc).toMatchObject({ extractionStatus: 'succeeded', invoiceNumber: 'U-1', totalCents: 12100, description: 'Hosting maart', extraction: { model: 'daelder-ubl' }, lines: [{ vatCode: 'I21', amountCents: 10000, vatCents: 2100 }] });
    expect(await getDocument(A.ctx, doc.documentId!)).toMatchObject({ mimeType: 'application/xml', originalFilename: 'factuur.xml' });
    expect(await getDocument(A.ctx, doc.previewDocumentId!)).toMatchObject({ mimeType: 'application/pdf', originalFilename: 'factuur.pdf', sizeBytes: pdf.byteLength });
    // The same invoice again, as xml and as the pdf that came with the mail.
    expect(await upload(ublInvoice('U-1', { pdf }), 'nog-eens.xml')).toMatchObject({ id: doc.id, duplicate: true });
    expect(await upload(pdf)).toMatchObject({ id: doc.id, duplicate: true });
  });

  it('is the same purchase when its pdf was here first', async () => {
    const pdf = textPdf(invoiceText('U-9'));
    const first = await upload(pdf);
    expect(await upload(ublInvoice('U-9', { pdf }), 'factuur.xml')).toMatchObject({ id: first.id, duplicate: true });
  });

  it('never goes to the AI: it has nothing to add', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
    const doc = await upload(ublInvoice('U-2'), 'factuur.xml');
    expect(doc).toMatchObject({ totalCents: 12100, previewDocumentId: null, extraction: { model: 'daelder-ubl' } });
    expect(api.requests).toEqual([]);
  });

  it.each([
    ['another xml file', '<?xml version="1.0"?><Document><x/></Document>'],
    ['a drawing', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['a file with an entity', '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><Invoice>&x;</Invoice>'],
  ])('%s is refused and not stored', async (_, text) => {
    const count = async () => (await asOwner('select 1 from documents where administration_id = $1', [A.administrationId])).rowCount;
    const before = await count();
    await expect(upload(new TextEncoder().encode(text), 'factuur.xml')).rejects.toMatchObject({ code: 'validation' });
    expect(await count()).toBe(before);
  });
});

describe('a document that was waiting for an AI that is gone', () => {
  const waiting = async (bytes: Uint8Array<ArrayBuffer>) => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-anthropic-key');
    const { id } = await uploadPurchaseDocument(A.ctx, { filename: 'bon.pdf', bytes, extract: false });
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect((await getPurchaseDocument(A.ctx, id)).extractionStatus).toBe('pending');
    return extractPurchaseDocument(A.ctx, { id });
  };

  it('a pdf is read here after all', async () => {
    expect(await waiting(textPdf(invoiceText('W-1')))).toMatchObject({ extractionStatus: 'succeeded', invoiceNumber: 'W-1', extraction: { model: 'daelder-pdf' } });
  });

  it('a photo is not', async () => {
    expect((await waiting(Uint8Array.from([...PNG, 3]))).extraction).toMatchObject({ status: 'failed', error: expect.stringMatching(/geen tekst/) });
  });
});

describe('too many pdfs at a time', () => {
  it('the pdf waits and can be read later, also when it is busy again', async () => {
    let done = () => {};
    const free = new Promise<void>((resolve) => (done = resolve));
    const others = Array.from({ length: 21 }, () => inTurn(`read-pdf:${A.administrationId}`, 1, () => free));
    const doc = await upload(textPdf(invoiceText('Q-1')));
    expect(doc).toMatchObject({ status: 'draft', extractionStatus: 'pending' });
    expect(await extractPurchaseDocument(A.ctx, { id: doc.id })).toMatchObject({ extractionStatus: 'pending' });
    // Somebody else does not wait for it.
    expect(await upload(textPdf(invoiceText('Q-2')), 'factuur.pdf', B.ctx)).toMatchObject({ invoiceNumber: 'Q-2' });
    done();
    await Promise.all(others);
    expect(await extractPurchaseDocument(A.ctx, { id: doc.id })).toMatchObject({ extractionStatus: 'succeeded', invoiceNumber: 'Q-1' });
  });
});

describe('the thread that reads a pdf', () => {
  it('gives the text with its place', async () => {
    expect(await pdfTextItems(textPdf('Een  Twee'))).toEqual([expect.objectContaining({ page: 1, x: 40, y: 790, text: 'Een' }), expect.objectContaining({ x: 75, text: 'Twee' })]);
  });

  it('stops at the time limit, and leaves the bytes of the caller alone', async () => {
    const bytes = textPdf('Een');
    expect(await pdfTextItems(bytes, 0)).toEqual([]);
    expect(bytes.byteLength).toBeGreaterThan(100);
  });
});
