import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as uploadViaUrl } from '../../src/app/api/uploads/route';
import { setExtractor } from '../../src/lib/extraction';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { answer, extractorAnswers, invoiceText, pdfBytes, textPdf, ublInvoice } from '../helpers/purchases';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md 8, fase 4: the purchase tools with the real MCP client; upload books nothing, booking
// does; a token of A never reads or changes B.

const phase4 = (access: 'read' | 'write') => Object.entries(TOOL_MANIFEST).filter(([, t]) => t.phase === 4 && t.access === access).map(([n]) => n);
const READ_TOOLS = phase4('read');
const WRITE_TOOLS = phase4('write');

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b = { draft: '', booked: '' };

async function connect(t: { userId: string; administrationId: string }, scope = 'read write'): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(JSON.stringify(res.content));
  return res.structuredContent as T;
}

async function callError(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await client.callTool({ name, arguments: args });
  expect(res.isError, `${name} should fail`).toBe(true);
  return JSON.stringify(res.content);
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

beforeAll(async () => {
  server = await startAppServer();
  A = await createTenant('MCP Inkoop A');
  B = await createTenant('MCP Inkoop B');
  extractorAnswers(answer({ supplier: { name: 'Leverancier van B', vat_id: 'NL000000003B03', kvk_number: null, country_code: 'NL', iban: null } }));
  b.draft = (await uploadPurchaseDocument(B.ctx, { filename: 'b.pdf', bytes: pdfBytes() })).id;
  const booked = await uploadPurchaseDocument(B.ctx, { filename: 'b2.pdf', bytes: pdfBytes() });
  await updatePurchaseDocumentDraft(B.ctx, { id: booked.id, newSupplier: { companyName: 'Leverancier van B' } });
  b.booked = (await bookPurchaseDocument(B.ctx, { id: booked.id })).id;
});

afterAll(async () => {
  setExtractor(null);
  await server?.close();
});

describe('tools/list', () => {
  it('lists the phase 4 tools with annotations and without an administration parameter', async () => {
    const client = await connect(A);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const name of [...READ_TOOLS, ...WRITE_TOOLS]) expect(names, name).toContain(name);
    expect(READ_TOOLS.length + WRITE_TOOLS.length).toBe(8);
    // Not via MCP (SPEC.md 12): deleting.
    expect(names.filter((n) => /delete|verwijder/.test(n))).toEqual([]);
    for (const name of READ_TOOLS) expect(tools.find((t) => t.name === name)?.annotations?.readOnlyHint, name).toBe(true);
    for (const name of WRITE_TOOLS) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
      expect((tool.inputSchema as { required?: string[] }).required, name).toContain('idempotency_key');
      expect(JSON.stringify(tool.inputSchema), name).not.toMatch(/administration/);
    }
    await client.close();
  });
});

describe('several documents through MCP', () => {
  it('one call per file: each its own draft, and a refused file does not stop the next', async () => {
    const client = await connect(A);
    extractorAnswers(answer());
    const ids: string[] = [];
    for (const n of [1, 2]) ids.push((await call<{ id: string }>(client, 'upload_purchase_document', { filename: `stuk-${n}.pdf`, content_base64: b64(pdfBytes()), idempotency_key: `many-${n}` })).id);
    expect(await callError(client, 'upload_purchase_document', { filename: 'x.pdf', content_base64: b64(new TextEncoder().encode('<html>niet een pdf</html>')), idempotency_key: 'many-3' })).toMatch(/een pdf, een foto/);
    ids.push((await call<{ id: string }>(client, 'upload_purchase_document', { filename: 'stuk-4.pdf', content_base64: b64(pdfBytes()), idempotency_key: 'many-4' })).id);
    expect(new Set(ids).size).toBe(3);
    const list = await call<{ items: { id: string }[] }>(client, 'list_purchase_documents', {});
    expect(list.items.map((d) => d.id)).toEqual(expect.arrayContaining(ids));
    await client.close();
  });
});

describe('from upload to booked journal entry through MCP', () => {
  it('upload makes a draft without journal entry; book makes the entry; the supplier remembers the category', async () => {
    const client = await connect(A);
    extractorAnswers(answer());
    const entriesBefore = (await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1', [A.administrationId])).rows[0]!.n;
    const bytes = pdfBytes();
    const draft = await call<{ id: string; status: string; journalEntryId: string | null; lines: { id: string; vatCodeId: string; amountCents: number; vatCents: number | null }[]; extraction: { supplier: { name: string } } }>(
      client,
      'upload_purchase_document',
      { filename: 'factuur.pdf', content_base64: b64(bytes), idempotency_key: 'mcp-upload-1' },
    );
    expect(draft).toMatchObject({ status: 'draft', journalEntryId: null, duplicate: false });
    expect(draft.extraction.supplier.name).toBe('Voorbeeld Hosting B.V.');
    expect((await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1', [A.administrationId])).rows[0]!.n).toBe(entriesBefore);

    // Same file again: same draft. Same key: same answer.
    const again = await call<{ id: string; duplicate: boolean }>(client, 'upload_purchase_document', { filename: 'kopie.pdf', content_base64: b64(bytes), idempotency_key: 'mcp-upload-2' });
    expect(again).toMatchObject({ id: draft.id, duplicate: true });
    const replay = await call<{ id: string }>(client, 'upload_purchase_document', { filename: 'factuur.pdf', content_base64: b64(bytes), idempotency_key: 'mcp-upload-1' });
    expect(replay.id).toBe(draft.id);

    const hosting = await accountId(A.administrationId, '4220');
    const updated = await call<{ contactId: string; totalCents: number }>(client, 'update_purchase_document_draft', {
      id: draft.id,
      new_supplier: { company_name: 'Voorbeeld Hosting B.V.', vat_id: 'NL000099998B57', country_code: 'NL' },
      lines: [{ description: 'Hosting', ledger_account_id: hosting, vat_code_id: draft.lines[0]!.vatCodeId, amount_cents: 10000, vat_cents: 2100 }],
      idempotency_key: 'mcp-update-1',
    });
    expect(updated.totalCents).toBe(12100);
    const booked = await call<{ status: string; journalEntryId: string; openCents: number }>(client, 'book_purchase_document', { id: draft.id, idempotency_key: 'mcp-book-1' });
    expect(booked).toMatchObject({ status: 'booked', openCents: 12100 });
    const lines = await asOwner<{ code: string; amount_cents: number }>(
      `select a.code, l.amount_cents::int from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.entry_id = $1 order by l.line_no`,
      [booked.journalEntryId],
    );
    expect(lines.rows).toEqual([
      { code: '4220', amount_cents: 10000 },
      { code: '1400', amount_cents: 2100 },
      { code: '1600', amount_cents: -12100 },
    ]);
    const via = await asOwner<{ created_via: string }>('select created_via from journal_entries where id = $1', [booked.journalEntryId]);
    expect(via.rows[0]?.created_via).toBe('mcp');
    // Booking twice with the same key returns the same answer; with a new key it is refused.
    expect((await call<{ journalEntryId: string }>(client, 'book_purchase_document', { id: draft.id, idempotency_key: 'mcp-book-1' })).journalEntryId).toBe(booked.journalEntryId);
    expect(await callError(client, 'book_purchase_document', { id: draft.id, idempotency_key: 'mcp-book-2' })).toMatch(/validation/);

    // The next document of this supplier gets the remembered category.
    const next = await call<{ id: string; contactId: string; lines: { ledgerAccountId: string }[]; warnings: { code: string; purchaseDocumentId?: string }[] }>(client, 'upload_purchase_document', { filename: 'volgende.pdf', content_base64: b64(pdfBytes()), idempotency_key: 'mcp-upload-3' });
    expect(next.contactId).toBe(updated.contactId);
    expect(next.lines[0]?.ledgerAccountId).toBe(hosting);

    // Read tools.
    const list = await call<{ items: { id: string }[] }>(client, 'list_purchase_documents', { status: 'booked' });
    expect(list.items.map((i) => i.id)).toContain(draft.id);
    const got = await call<{ id: string; status: string }>(client, 'get_purchase_document', { id: draft.id });
    expect(got).toMatchObject({ id: draft.id, status: 'booked' });

    // Paid privately, then a fresh one reversed.
    const paid = await call<{ openCents: number; paid: boolean }>(client, 'register_private_payment', { id: draft.id, idempotency_key: 'mcp-private-1' });
    expect(paid).toMatchObject({ openCents: 0, paid: true });
    // On the wrong document: taken back, and registered again.
    const back = await call<{ openCents: number; paid: boolean }>(client, 'reverse_private_payment', { id: draft.id, date: '2026-12-01', idempotency_key: 'mcp-private-2' });
    expect(back).toMatchObject({ openCents: 12100, paid: false });
    expect(await call<{ paid: boolean }>(client, 'register_private_payment', { id: draft.id, idempotency_key: 'mcp-private-3' })).toMatchObject({ paid: true });
    // It has the same invoice number (B71): a warning, a refusal that names the other document, then a confirmed booking.
    expect(next.lines).toHaveLength(1);
    expect(next.warnings).toContainEqual(expect.objectContaining({ code: 'duplicate_invoice_number', purchaseDocumentId: draft.id }));
    const refusal = await callError(client, 'book_purchase_document', { id: next.id, idempotency_key: 'mcp-book-3' });
    expect(refusal).toMatch(/conflict: Factuurnummer VH-2026-0042/);
    expect(refusal).toContain(draft.id);
    expect(refusal).toMatch(/Vraag de gebruiker.*confirm_duplicate/);
    expect((await call<{ status: string }>(client, 'get_purchase_document', { id: next.id })).status).toBe('draft');
    const nextBooked = await call<{ id: string }>(client, 'book_purchase_document', { id: next.id, confirm_duplicate: true, idempotency_key: 'mcp-book-3' });
    const replacement = await call<{ status: string; replacesId: string }>(client, 'reverse_purchase_document', { id: nextBooked.id, date: '2026-12-01', idempotency_key: 'mcp-reverse-1' });
    expect(replacement).toMatchObject({ status: 'draft', replacesId: nextBooked.id });
    await client.close();
  });

  it('a document whose payment is already booked as costs is refused with the bank transaction (B71)', async () => {
    const C = await createTenant('MCP Inkoop betaald');
    const client = await connect(C);
    const { bankAccountId } = await importBankFile(C.ctx, { filename: 'a.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-03-10', amountCents: -12100, name: 'Voorbeeld Hosting B.V.' }]) });
    const [payment] = (await listBankTransactions(C.ctx, { bankAccountId, status: 'unprocessed' })).items;
    await bookBankTransaction(C.ctx, { id: payment!.id, booking: { type: 'direct', ledgerAccountId: await accountId(C.administrationId, '4220'), vatCodeId: await vatCodeId(C.administrationId, 'I21') } });
    const draft = await call<{ id: string; warnings: { code: string; bankTransactionId?: string }[] }>(client, 'upload_purchase_document', { filename: 'f.pdf', content_base64: b64(pdfBytes()), idempotency_key: 'paid-1' });
    expect(draft.warnings).toContainEqual(expect.objectContaining({ code: 'payment_booked_directly', bankTransactionId: payment!.id }));
    await updatePurchaseDocumentDraft(C.ctx, { id: draft.id, newSupplier: { companyName: 'Voorbeeld Hosting B.V.' } });
    const refusal = await callError(client, 'book_purchase_document', { id: draft.id, idempotency_key: 'paid-2' });
    expect(refusal).toContain(`banktransactie ${payment!.id}`);
    expect(refusal).toMatch(/Vraag de gebruiker.*confirm_duplicate/);
    await client.close();
  });

  it('without AI the app reads an e-invoice and a pdf, and a photo is left to fill in', async () => {
    setExtractor(null);
    const client = await connect(A);
    const upload = (filename: string, bytes: Uint8Array) => call<{ id: string; documentId: string; extraction: { model: string; totalCents: number | null } | null; totalCents: number | null; lines: { vatCode: string }[] }>(client, 'upload_purchase_document', { filename, content_base64: b64(bytes), idempotency_key: filename });
    expect(await upload('zelf.xml', ublInvoice('MCP-U1'))).toMatchObject({ invoiceNumber: 'MCP-U1', totalCents: 12100, extraction: { model: 'daelder-ubl', totalCents: 12100 }, lines: [{ vatCode: 'I21', amountCents: 10000 }] });
    expect(await upload('zelf.pdf', textPdf(invoiceText('MCP-P1')))).toMatchObject({ invoiceNumber: 'MCP-P1', totalCents: 12100, extraction: { model: 'daelder-pdf' } });
    const photo = await upload('zelf.png', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array<number>(20).fill(7)]));
    expect(photo).toMatchObject({ status: 'draft', extraction: null, lines: [] });
    // What could not be read is filled in with the same tool as always.
    const filled = await call(client, 'update_purchase_document_draft', {
      id: photo.id, invoice_date: '2026-03-02', new_supplier: { company_name: 'Voorbeeld Foto' }, idempotency_key: 'zelf-foto',
      lines: [{ ledger_account_id: await accountId(A.administrationId, '4300'), vat_code_id: await vatCodeId(A.administrationId, 'I21'), amount_cents: 1000 }],
    });
    expect(filled).toMatchObject({ totalCents: 1210 });
    await client.close();
  });

  it('request_document_upload gives a one-time URL that creates a draft', async () => {
    const client = await connect(A);
    extractorAnswers(answer());
    const res = await call<{ uploadUrl: string; method: string }>(client, 'request_document_upload', { idempotency_key: 'mcp-url-1' });
    expect(res.method).toBe('POST');
    const url = new URL(res.uploadUrl);
    url.searchParams.set('filename', 'groot.pdf');
    const upload = await uploadViaUrl(new Request(url, { method: 'POST', body: pdfBytes() }));
    expect(upload.status).toBe(201);
    const doc = (await upload.json()) as { id: string };
    expect((await call<{ id: string; status: string }>(client, 'get_purchase_document', { id: doc.id })).status).toBe('draft');
    await client.close();
  });

  it('write tools need the write scope', async () => {
    const client = await connect(A, 'read');
    const res = await client.callTool({ name: 'upload_purchase_document', arguments: { filename: 'x.pdf', content_base64: b64(pdfBytes()), idempotency_key: 'k' } }).catch((e: unknown) => e);
    expect(String(res instanceof Error ? res.message : JSON.stringify(res))).toMatch(/insufficient[_ ]scope|403/i);
    await client.close();
  });

  it('refuses content that is not base64 or not a pdf or photo', async () => {
    const client = await connect(A);
    expect(await callError(client, 'upload_purchase_document', { filename: 'x.pdf', content_base64: 'dit is geen base64!!', idempotency_key: 'bad-1' })).toMatch(/base64/);
    expect(await callError(client, 'upload_purchase_document', { filename: 'x.pdf', content_base64: b64(new TextEncoder().encode('<html>niet een pdf</html>')), idempotency_key: 'bad-2' })).toMatch(/een pdf, een foto/);
    await client.close();
  });
});

describe('MCP tenant isolation: a token of A never reads or changes B', () => {
  it('read tools do not return B documents', async () => {
    const client = await connect(A);
    const list = await call<{ items: { id: string }[] }>(client, 'list_purchase_documents', {});
    expect(list.items.map((i) => i.id)).not.toContain(b.draft);
    expect(list.items.map((i) => i.id)).not.toContain(b.booked);
    expect(await callError(client, 'get_purchase_document', { id: b.draft })).toMatch(/not_found/);
    await client.close();
  });

  it('write tools refuse B ids and leave B unchanged', async () => {
    const before = await asOwner(`select * from purchase_documents where administration_id = $1 order by id`, [B.administrationId]);
    const client = await connect(A);
    const vat = await vatCodeId(A.administrationId, 'I21');
    const account = await accountId(A.administrationId, '4220');
    for (const [name, args] of [
      ['update_purchase_document_draft', { id: b.draft, description: 'gekaapt', lines: [{ ledger_account_id: account, vat_code_id: vat, amount_cents: 1 }] }],
      ['book_purchase_document', { id: b.draft }],
      ['register_private_payment', { id: b.booked }],
      ['reverse_private_payment', { id: b.booked, date: '2026-12-01' }],
      ['reverse_purchase_document', { id: b.booked, date: '2026-12-01' }],
    ] as const) {
      expect(await callError(client, name, { ...args, idempotency_key: `iso-${name}` })).toMatch(/not_found/);
    }
    expect((await asOwner(`select * from purchase_documents where administration_id = $1 order by id`, [B.administrationId])).rows).toEqual(before.rows);
    await client.close();
  });

  it('a token of user A claiming administration B is refused', async () => {
    const client = await connect({ userId: A.userId, administrationId: B.administrationId });
    for (const name of READ_TOOLS) {
      const res = await client.callTool({ name, arguments: name === 'get_purchase_document' ? { id: b.draft } : {} });
      expect(res.isError, name).toBe(true);
      expect(JSON.stringify(res.content)).toMatch(/forbidden/);
    }
    await client.close();
  });
});
