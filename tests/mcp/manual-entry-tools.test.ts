import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { createManualEntryDraft, getManualEntry, listManualEntries, postManualEntry } from '../../src/services/manual-entries';
import { closeVatQuarter, setVatReturnFiledOn } from '../../src/services/closing';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import { accountId, asOwner, createTenant, vatCodeId } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { completeSeller, dutchCustomer, finalInvoice, germanCustomer } from '../helpers/sales';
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
  b.costs = await accountId(B.administrationId, '4200');
  b.draft = (await createManualEntryDraft(B.ctx, { date: '2026-05-01', description: 'Concept van B', lines: [{ ledgerAccountId: b.costs, amountCents: 100 }] })).id;
  await completeSeller(B.ctx);
  b.invoice = (await finalInvoice(B.ctx, (await dutchCustomer(B.ctx)).id)).id;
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
    const costs = await accountId(A.administrationId, '4200');
    const software = await accountId(A.administrationId, '4210');
    const receivable = await accountId(A.administrationId, '1400');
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

  it('keeps the closed VAT quarter that a draft corrects, for the user to post (B250)', async () => {
    const C = await createTenant('MCP Memoriaal correctie');
    await closeVatQuarter(C.ctx, { year: 2026, quarter: 1 });
    const client = await connect(C);
    const args = {
      date: '2026-05-01',
      description: 'Voorbelasting vergeten',
      lines: [
        { ledger_account_id: await accountId(C.administrationId, '1400'), amount_cents: 2100, vat_code_id: await vatCodeId(C.administrationId, 'I21') },
        { ledger_account_id: await accountId(C.administrationId, '4200'), amount_cents: -2100 },
      ],
    };
    type Corrects = { id: string; correctsQuarter: { year: number; quarter: number } | null };
    const [q1, q2] = [{ year: 2026, quarter: 1 }, { year: 2026, quarter: 2 }];
    expect(await callError(client, 'create_manual_entry_draft', { ...args, corrects_quarter: q2, idempotency_key: 'me-c0' })).toMatch(/Van Q2 2026 is in Daelder geen btw-aangifte afgesloten/);
    const d = await call<Corrects>(client, 'create_manual_entry_draft', { ...args, corrects_quarter: q1, idempotency_key: 'me-c1' });
    expect(d.correctsQuarter).toEqual(q1);
    expect((await call<Corrects>(client, 'update_manual_entry_draft', { id: d.id, corrects_quarter: null, idempotency_key: 'me-c2' })).correctsQuarter).toBeNull();
    expect((await call<Corrects>(client, 'update_manual_entry_draft', { id: d.id, corrects_quarter: q1, idempotency_key: 'me-c3' })).correctsQuarter).toEqual(q1);
    expect((await call<Corrects>(client, 'update_manual_entry_draft', { id: d.id, description: 'Anders', idempotency_key: 'me-c4' })).correctsQuarter).toEqual(q1);
    // Without the quarter an entry dated in it cannot be posted, and the tool says to ask the user first.
    const unnamed = await call<Corrects>(client, 'create_manual_entry_draft', { ...args, date: '2026-02-01', idempotency_key: 'me-c5' });
    await expect(postManualEntry(C.ctx, { id: unnamed.id })).rejects.toMatchObject({ message: expect.stringContaining("kies dan Q1 2026 bij 'Verbetert de btw-aangifte over'") });
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === 'create_manual_entry_draft')!.description).toMatch(/zonder corrects_quarter niet definitief te maken\. Vraag de gebruiker dan eerst/);
    await postManualEntry(C.ctx, { id: d.id });
    expect(await call(client, 'get_vat_quarter', q2)).toMatchObject({ payableCents: 0, waitingCorrections: [{ ...q1, entries: [{ manualEntryId: d.id }], choiceNeeded: true }] });
    await client.close();
  });

  it('a line with a code for EU services names the customer, and no other line takes one', async () => {
    const C = await createTenant('MCP Memoriaal klant');
    const client = await connect(C);
    const { tools } = await client.listTools();
    for (const name of ['create_manual_entry_draft', 'update_manual_entry_draft']) expect(tools.find((t) => t.name === name)!.description).toContain('contact_id');
    const customer = (await germanCustomer(C.ctx)).id;
    const [deposits, revenue] = [await accountId(C.administrationId, '0510'), await accountId(C.administrationId, '8000')];
    const line = async (code: string, contact_id?: string) => ({ ledger_account_id: revenue, amount_cents: -50000, vat_code_id: await vatCodeId(C.administrationId, code), ...(contact_id ? { contact_id } : {}) });
    const args = async (...l: Parameters<typeof line>) => ({ date: '2026-05-01', description: 'Dienst naar Duitsland', lines: [{ ledger_account_id: deposits, amount_cents: 50000 }, await line(...l)] });
    type WithContact = { id: string; lines: { contactId?: string }[] };

    expect(await callError(client, 'create_manual_entry_draft', { ...(await args('V0', customer)), idempotency_key: 'me-k0' })).toMatch(/Regel 2: Alleen een regel met een btw-code die het btw-id van de klant vraagt.*Laat contact_id op deze regel weg/);
    const d = await call<WithContact>(client, 'create_manual_entry_draft', { ...(await args('VEUD')), idempotency_key: 'me-k1' });
    expect(d.lines.map((l) => l.contactId)).toEqual([undefined, undefined]);
    await expect(postManualEntry(C.ctx, { id: d.id })).rejects.toThrow('Regel 2: Btw-code VEUD vraagt het btw-id van de klant.');
    expect(await callError(client, 'update_manual_entry_draft', { id: d.id, lines: (await args('V0', customer)).lines, idempotency_key: 'me-k2' })).toContain('contact_id');
    const updated = await call<WithContact>(client, 'update_manual_entry_draft', { id: d.id, lines: (await args('VEUD', customer)).lines, idempotency_key: 'me-k3' });
    expect(updated.lines.map((l) => l.contactId)).toEqual([undefined, customer]);
    await postManualEntry(C.ctx, { id: d.id });
    expect(await call<WithContact>(client, 'get_manual_entry', { id: d.id })).toMatchObject({ status: 'posted', lines: [{}, { contactId: customer }] });
    expect((await call<{ items: WithContact[] }>(client, 'list_manual_entries', {})).items[0]!.lines[1]).toMatchObject({ contactId: customer });
    expect(await call(client, 'get_vat_report', { year: 2026, quarter: 2 })).toMatchObject({ icp: { items: [{ vatId: 'DE123456789', contactId: customer, servicesCents: 50000 }], missingVatIdCents: 0 } });
    await client.close();
  });

  it('get_vat_quarter gives the figures of a supplement, before and after the user closes it (B252)', async () => {
    const C = await createTenant('MCP Suppletie');
    const q1 = { year: 2026, quarter: 1 };
    const ret = await closeVatQuarter(C.ctx, q1);
    const code = await vatCodeId(C.administrationId, 'V21');
    const line = async (account: string, amountCents: number, vatCodeId?: string) => ({ ledgerAccountId: await accountId(C.administrationId, account), amountCents, vatCodeId });
    const d = await createManualEntryDraft(C.ctx, { date: '2026-05-01', description: 'Vergeten factuur', correctsQuarter: q1, lines: [await line('1000', 605000), await line('8000', -500000, code), await line('1500', -105000, code)] });
    await postManualEntry(C.ctx, { id: d.id });
    const client = await connect(C);
    const figures = { priorPayableCents: 0, payableCents: 105000, vatReturn: { rubrics: { '1a': { rounded: { baseCents: 500000, vatCents: 105000 } } } }, interestFreeThrough: '2027-03-31', correctableThrough: '2031-12-31', termPassed: false, termNotice: null };
    expect(await call(client, 'get_vat_quarter', q1)).toMatchObject({ supplement: { ...figures, blockedBy: { kind: 'return', supplementNo: null, vatReturnId: ret.vatReturnId } }, supplements: [], rubric3b: null });
    await setVatReturnFiledOn(C.ctx, { vatReturnId: ret.vatReturnId!, filedOn: '2026-04-20' });
    expect(await call(client, 'get_vat_quarter', q1)).toMatchObject({ supplement: { blockedBy: null } });
    expect((await client.listTools()).tools.find((t) => t.name === 'get_vat_quarter')!.description).toContain('termPassed true');
    const { vatReturnId } = await closeVatSupplement(C.ctx, q1);
    expect(await call(client, 'get_vat_quarter', q1)).toMatchObject({ supplement: null, supplements: [{ ...figures, vatReturnId, supplementNo: 1, filedOn: null, corrections: { entries: [{ manualEntryId: d.id }] } }] });
    await client.close();
  });

  it('refuses without the write scope', async () => {
    const client = await connect(A, 'read');
    const res = await client.callTool({ name: 'create_manual_entry_draft', arguments: { date: '2026-05-01', description: 'x', lines: [], idempotency_key: 'me-r' } }).catch((e: Error) => e);
    expect(res instanceof Error ? res.message : JSON.stringify(res)).toMatch(/insufficient.?scope|403/i);
  });

  it('a token of A cannot refer to accounts or invoices of B and never sees or changes B', async () => {
    const client = await connect(A);
    const own = await accountId(A.administrationId, '4200');
    const err = await callError(client, 'create_manual_entry_draft', { date: '2026-05-01', description: 'x', lines: [{ ledger_account_id: b.costs, amount_cents: 100 }, { ledger_account_id: own, amount_cents: -100 }], idempotency_key: 'me-b1' });
    expect(err).toMatch(/bestaat niet in deze administratie/);
    const err2 = await callError(client, 'create_manual_entry_draft', {
      date: '2026-05-01',
      description: 'x',
      lines: [{ ledger_account_id: await accountId(A.administrationId, '1100'), amount_cents: 100, sales_invoice_id: b.invoice }, { ledger_account_id: own, amount_cents: -100 }],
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
