import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { createManualEntryDraft, getManualEntry, listManualEntries, postManualEntry } from '../../src/services/manual-entries';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { completeSeller, belgianCustomer, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md 8, fase 6: create_manual_entry_draft with the real MCP client. Posting a memoriaal and
// closing a period are not MCP tools. The administration comes from the token: A never reads or
// changes B.

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const b = { draft: '', costs: '', invoice: '' };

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

type Draft = { id: string; status: string; differenceCents: number; createdVia: string; lines: { ledgerAccountId: string; amountCents: number; salesInvoiceId: string | null; vatCodeId: string | null }[] };

beforeAll(async () => {
  server = await startAppServer();
  A = await createTenant('MCP Memoriaal A');
  B = await createTenant('MCP Memoriaal B');
  b.costs = await accountId(B.administrationId, '612000');
  b.draft = (await createManualEntryDraft(B.ctx, { date: '2026-05-01', description: 'Concept van B', lines: [{ ledgerAccountId: b.costs, amountCents: 100 }] })).id;
  await completeSeller(B.ctx);
  b.invoice = (await finalInvoice(B.ctx, (await belgianCustomer(B.ctx)).id)).id;
});

afterAll(async () => {
  await server?.close();
});

describe('manual entry tools with the real MCP client', () => {
  it('lists the memoriaal draft tools and request_export as the phase 6 write tools; closing and posting are not tools', async () => {
    const client = await connect(A);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(Object.entries(TOOL_MANIFEST).filter(([, t]) => t.phase === 6 && t.access === 'write').map(([n]) => n)).toEqual(['create_manual_entry_draft', 'update_manual_entry_draft', 'request_export']);
    const tool = tools.find((t) => t.name === 'create_manual_entry_draft');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect((tool?.inputSchema as { required?: string[] }).required).toContain('idempotency_key');
    for (const n of names) expect(n).not.toMatch(/close|closing|lock|post_manual|vat_return|fiscal_year/);
    await client.close();
  });

  it('creates a draft in the administration of the token; nothing is booked; the same key gives the same draft', async () => {
    const client = await connect(A);
    const costs = await accountId(A.administrationId, '612000');
    const software = await accountId(A.administrationId, '612300');
    const receivable = await accountId(A.administrationId, '411000');
    const i21 = await vatCodeId(A.administrationId, 'I21');
    const args = {
      date: '2026-05-01',
      description: 'Correctie licentie',
      lines: [
        { ledger_account_id: software, amount_cents: 12100 },
        { ledger_account_id: costs, amount_cents: -10000, description: 'Was 4200' },
        { ledger_account_id: receivable, amount_cents: -2100, vat_code_id: i21 },
      ],
      idempotency_key: 'me-1',
    };
    const d = await call<Draft>(client, 'create_manual_entry_draft', args);
    expect(d).toMatchObject({ status: 'draft', differenceCents: 0, createdVia: 'mcp' });
    expect(d.lines.map((l) => [l.amountCents, l.vatCodeId])).toEqual([[12100, null], [-10000, null], [-2100, i21]]);
    const again = await call<Draft>(client, 'create_manual_entry_draft', args);
    expect(again.id).toBe(d.id);
    expect(await callError(client, 'create_manual_entry_draft', { ...args, description: 'Anders' })).toMatch(/idempotency key is al gebruikt/);
    const entries = await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1', [A.administrationId]);
    expect(entries.rows[0]!.n).toBe(0);
    const audit = await asOwner('select source, action from audit_log where administration_id = $1 and entity_id = $2', [A.administrationId, d.id]);
    expect(audit.rows).toEqual([{ source: 'mcp', action: 'manual_entry.create_draft' }]);
    // The user posts it in the app.
    expect((await postManualEntry(A.ctx, { id: d.id })).status).toBe('posted');
    await client.close();
  });

  it('refuses without the write scope', async () => {
    const client = await connect(A, 'read');
    const res = await client.callTool({ name: 'create_manual_entry_draft', arguments: { date: '2026-05-01', description: 'x', lines: [], idempotency_key: 'me-r' } }).catch((e: Error) => e);
    expect(res instanceof Error ? res.message : JSON.stringify(res)).toMatch(/insufficient.?scope|403/i);
  });

  it('a token of A cannot refer to accounts or invoices of B and never sees or changes B', async () => {
    const client = await connect(A);
    const own = await accountId(A.administrationId, '612000');
    const err = await callError(client, 'create_manual_entry_draft', { date: '2026-05-01', description: 'x', lines: [{ ledger_account_id: b.costs, amount_cents: 100 }, { ledger_account_id: own, amount_cents: -100 }], idempotency_key: 'me-b1' });
    expect(err).toMatch(/bestaat niet in deze administratie/);
    const err2 = await callError(client, 'create_manual_entry_draft', {
      date: '2026-05-01',
      description: 'x',
      lines: [{ ledger_account_id: await accountId(A.administrationId, '400000'), amount_cents: 100, sales_invoice_id: b.invoice }, { ledger_account_id: own, amount_cents: -100 }],
      idempotency_key: 'me-b2',
    });
    expect(err2).toMatch(/bestaat niet in deze administratie/);
    // There is no parameter for the administration: an extra field is refused.
    expect(await callError(client, 'create_manual_entry_draft', { date: '2026-05-01', description: 'x', lines: [{ ledger_account_id: own, amount_cents: 1 }], idempotency_key: 'me-b3', administration_id: B.administrationId })).toMatch(/administration_id|Unrecognized|unrecognized|Invalid/);
    expect((await listManualEntries(B.ctx)).items.map((m) => m.id)).toEqual([b.draft]);
    expect(await getManualEntry(B.ctx, b.draft)).toMatchObject({ description: 'Concept van B', status: 'draft' });
    // The same key in B is a different key: idempotency is per administration.
    const clientB = await connect(B);
    const d = await call<Draft>(clientB, 'create_manual_entry_draft', { date: '2026-05-01', description: 'B via MCP', lines: [{ ledger_account_id: b.costs, amount_cents: 1 }], idempotency_key: 'me-1' });
    expect((await listManualEntries(A.ctx)).items.map((m) => m.id)).not.toContain(d.id);
    await client.close();
    await clientB.close();
  });
});
