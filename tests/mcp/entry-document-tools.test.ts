import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as uploadViaUrl } from '../../src/app/api/uploads/route';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { createManualEntryDraft, postManualEntry } from '../../src/services/manual-entries';
import { FIXTURE_IBAN, ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { addPerson } from '../helpers/members';
import { pdfBytes } from '../helpers/purchases';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md fase 27, punt 9 (B238), with the real MCP client: a document goes with a manual entry or bank transaction
// through a one-time URL that is made for that one, and can be taken away while nothing was booked.

type Upload = { uploadUrl: string; instructions: string };
type WithDocuments = { documents: { id: string; documentId: string; filename: string }[] };

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
let client: Client;

async function connect(t: { userId: string }, scope = 'read write', administrationId = A.administrationId): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId, scope });
  const c = new Client({ name: 'daelder-test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return c;
}

async function call<T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(JSON.stringify(res.content));
  return res.structuredContent as T;
}

async function callError(name: string, args: Record<string, unknown>, by = client): Promise<string> {
  const res = await by.callTool({ name, arguments: args });
  expect(res.isError, `${name} should fail`).toBe(true);
  return JSON.stringify(res.content);
}

const key = () => ({ idempotency_key: randomUUID() });
const urlFor = async (target: Record<string, unknown>) => new URL((await call<Upload>('request_document_upload', { ...target, ...key() })).uploadUrl);

function post(url: URL, filename: string, bytes = pdfBytes()) {
  const u = new URL(url);
  u.searchParams.set('filename', filename);
  return uploadViaUrl(new Request(u, { method: 'POST', body: bytes }));
}

async function draft(t: typeof A): Promise<string> {
  const [costs, equity] = [await accountId(t.administrationId, '4900'), await accountId(t.administrationId, '0510')];
  return (await createManualEntryDraft(t.ctx, { date: '2025-02-01', description: 'Correctie', lines: [{ ledgerAccountId: costs, amountCents: 1000 }, { ledgerAccountId: equity, amountCents: -1000 }] })).id;
}

let days = 0;
/** Each on a day of its own: the same amount on the same day would be the same payment. */
async function transaction(t: typeof A): Promise<string> {
  const name = `Tegenpartij ${randomUUID().slice(0, 8)}`;
  await importBankFile(t.ctx, { filename: 'bank.csv', bytes: ingCsv(FIXTURE_IBAN, [{ date: `2025-02-0${++days}`, amountCents: -2500, name }]) });
  return (await listBankTransactions(t.ctx, { search: name })).items[0]!.id;
}

beforeAll(async () => {
  server = await startAppServer();
  A = await createTenant('MCP Stukken A');
  B = await createTenant('MCP Stukken B');
  client = await connect(A);
});
afterAll(async () => {
  await client?.close();
  await server?.close();
});

describe('a document with a booking through MCP', () => {
  it('goes with a manual entry: request, upload, see, open and take away', async () => {
    const id = await draft(A);
    const asked = await call<Upload>('request_document_upload', { manual_entry_id: id, ...key() });
    expect(asked.instructions).toContain('memoriaalboeking');
    const bytes = pdfBytes();
    const url = new URL(asked.uploadUrl);
    const upload = await post(url, 'contract.pdf', bytes);
    expect(upload.status).toBe(201);
    const added = (await upload.json()) as { id: string; documentId: string };
    expect(added).toMatchObject({ filename: 'contract.pdf', alreadyAttached: false });

    expect((await call<WithDocuments>('get_manual_entry', { id })).documents).toMatchObject([{ id: added.id, documentId: added.documentId, filename: 'contract.pdf' }]);
    expect(await call('get_document', { id: added.documentId })).toMatchObject({ kind: 'attachment', downloadUrl: expect.stringContaining('/api/documenten/') });
    expect((await call<{ items: unknown[] }>('list_purchase_documents', {})).items).toEqual([]);
    // One file per URL.
    expect((await post(url, 'anders.pdf')).status).toBe(409);
    // The same file through another URL is already there.
    expect((await post(await urlFor({ manual_entry_id: id }), 'contract.pdf', bytes)).status).toBe(200);

    expect(await call('remove_entry_document', { id: added.id, ...key() })).toEqual({ id: added.id });
    expect((await call<WithDocuments>('get_manual_entry', { id })).documents).toEqual([]);
  });

  it('stays with a posted entry and a booked transaction, where one can still be added', async () => {
    const entry = await draft(A);
    await postManualEntry(A.ctx, { id: entry });
    const tx = await transaction(A);
    await bookBankTransaction(A.ctx, { id: tx, booking: { type: 'private' } });
    for (const [target, tool, id] of [[{ manual_entry_id: entry }, 'get_manual_entry', entry], [{ bank_transaction_id: tx }, 'get_bank_transaction', tx]] as const) {
      expect((await post(await urlFor(target), 'brief.pdf')).status).toBe(201);
      const { documents } = await call<WithDocuments>(tool, { id });
      expect(documents.map((d) => d.filename)).toEqual(['brief.pdf']);
      expect(await callError('remove_entry_document', { id: documents[0]!.id, ...key() })).toMatch(/conflict/);
    }
  });

  it('only with the one the URL was made for', async () => {
    const [entry, other] = [await draft(A), await draft(A)];
    const tx = await transaction(A);
    const url = await urlFor({ manual_entry_id: entry });
    const plain = await urlFor({});
    const changed = (from: URL, change: (p: URLSearchParams) => void) => {
      const u = new URL(from);
      change(u.searchParams);
      return u;
    };
    for (const u of [
      changed(url, (p) => p.set('m', other)),
      changed(url, (p) => p.delete('m')),
      changed(url, (p) => (p.delete('m'), p.set('b', tx))),
      changed(url, (p) => (p.delete('m'), p.set('b', entry))),
      changed(plain, (p) => p.set('m', other)),
      changed(plain, (p) => p.set('b', tx)),
    ]) expect((await post(u, 'x.pdf')).status).toBe(403);
    // An extra parameter does not move it.
    expect((await post(changed(url, (p) => p.set('b', tx)), 'x.pdf')).status).toBe(201);
    const links = await asOwner('select manual_entry_id, bank_transaction_id from entry_documents where administration_id = $1 and (manual_entry_id = any($2) or bank_transaction_id = $3)', [A.administrationId, [entry, other], tx]);
    expect(links.rows).toEqual([{ manual_entry_id: entry, bank_transaction_id: null }]);
  });

  it('refuses two targets, one of somebody else, a role that may not book and a client that may only read', async () => {
    const entry = await draft(A);
    const theirs = await draft(B);
    expect(await callError('request_document_upload', { manual_entry_id: entry, bank_transaction_id: await transaction(A), ...key() })).toMatch(/niet allebei/);
    for (const target of [{ manual_entry_id: theirs }, { bank_transaction_id: await transaction(B) }]) expect(await callError('request_document_upload', { ...target, ...key() })).toMatch(/not_found/);

    const preparer = await addPerson(A.administrationId, 'preparer');
    const c = await connect(preparer);
    expect(await callError('request_document_upload', { manual_entry_id: entry, ...key() }, c)).toMatch(/forbidden/);
    await c.close();
    // Whoever loses the right after the URL was made cannot use it any more.
    const bookkeeper = await addPerson(A.administrationId, 'bookkeeper');
    const d = await connect(bookkeeper);
    const res = await d.callTool({ name: 'request_document_upload', arguments: { manual_entry_id: entry, ...key() } });
    await asOwner(`update memberships set role = 'viewer' where administration_id = $1 and user_id = $2`, [A.administrationId, bookkeeper.userId]);
    expect((await post(new URL((res.structuredContent as Upload).uploadUrl), 'x.pdf')).status).toBe(403);
    await d.close();

    const reader = await connect(A, 'read');
    const refused = await reader.callTool({ name: 'remove_entry_document', arguments: { id: randomUUID(), ...key() } }).catch((e: unknown) => e);
    expect(String(refused instanceof Error ? refused.message : JSON.stringify(refused))).toMatch(/insufficient[_ ]scope|403/i);
    await reader.close();
  });

  it('does not take away a document of B', async () => {
    const theirs = await draft(B);
    const b = await connect(B, 'read write', B.administrationId);
    const res = await b.callTool({ name: 'request_document_upload', arguments: { manual_entry_id: theirs, ...key() } });
    const upload = await post(new URL((res.structuredContent as Upload).uploadUrl), 'b.pdf');
    expect(upload.status).toBe(201);
    const { id } = (await upload.json()) as { id: string };
    expect(await callError('remove_entry_document', { id, ...key() })).toMatch(/not_found/);
    expect((await asOwner('select 1 from entry_documents where id = $1', [id])).rowCount).toBe(1);
    await b.close();
  });
});
