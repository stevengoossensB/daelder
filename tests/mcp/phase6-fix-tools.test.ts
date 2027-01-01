import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOnboarding } from '../../src/services/administration';
import { closeFiscalYear } from '../../src/services/closing';
import { createManualEntryDraft, getManualEntry, postManualEntry } from '../../src/services/manual-entries';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { completeSeller, dutchCustomer, finalInvoice } from '../helpers/sales';
import { signAccessToken } from '../helpers/tokens';

// Review finding 11 (phase 6): list_manual_entries, get_manual_entry, update_manual_entry_draft,
// get_vat_quarter and get_trial_balance through the real MCP client; the administration comes from
// the token, so A never reads or changes B.

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;
const a = { draft: '', costs: '', software: '' };
const b = { draft: '' };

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

beforeAll(async () => {
  server = await startAppServer();
  A = await createTenant('MCP herstel A');
  B = await createTenant('MCP herstel B');
  a.costs = await accountId(A.administrationId, '4200');
  a.software = await accountId(A.administrationId, '4210');
  a.draft = (await createManualEntryDraft(A.ctx, { date: '2026-05-01', description: 'Concept van A', lines: [] })).id;
  b.draft = (await createManualEntryDraft(B.ctx, { date: '2026-05-01', description: 'Concept van B', lines: [] })).id;
  await completeSeller(A.ctx);
  await finalInvoice(A.ctx, (await dutchCustomer(A.ctx)).id, { invoiceDate: '2025-02-10', amountCents: 10050 });
});

afterAll(async () => {
  await server?.close();
});

describe('memoriaal read and update tools', () => {
  it('list_manual_entries and get_manual_entry read the drafts of the token administration only', async () => {
    const client = await connect(A, 'read');
    const list = await call<{ items: { id: string; description: string }[] }>(client, 'list_manual_entries', {});
    expect(list.items.map((m) => m.description)).toEqual(['Concept van A']);
    expect(await call<{ id: string; status: string }>(client, 'get_manual_entry', { id: a.draft })).toMatchObject({ id: a.draft, status: 'draft' });
    expect(await callError(client, 'get_manual_entry', { id: b.draft })).toMatch(/not_found/);
    await client.close();
  });

  it('update_manual_entry_draft needs the write scope, changes the draft of A and never the draft of B', async () => {
    const reader = await connect(A, 'read');
    const refused = await reader.callTool({ name: 'update_manual_entry_draft', arguments: { id: a.draft, description: 'x', idempotency_key: 'u-r' } }).catch((e: Error) => e);
    expect(refused instanceof Error ? refused.message : JSON.stringify(refused)).toMatch(/insufficient.?scope|403/i);
    await reader.close().catch(() => undefined);
    const client = await connect(A);
    const updated = await call<{ description: string; differenceCents: number; lines: unknown[] }>(client, 'update_manual_entry_draft', {
      id: a.draft,
      description: 'Herindeling',
      lines: [
        { ledger_account_id: a.software, amount_cents: 1500 },
        { ledger_account_id: a.costs, amount_cents: -1500 },
      ],
      idempotency_key: 'u-1',
    });
    expect(updated).toMatchObject({ description: 'Herindeling', differenceCents: 0 });
    expect(updated.lines).toHaveLength(2);
    expect(await callError(client, 'update_manual_entry_draft', { id: b.draft, description: 'gekaapt', idempotency_key: 'u-2' })).toMatch(/not_found/);
    expect((await getManualEntry(B.ctx, b.draft)).description).toBe('Concept van B');
    await client.close();
  });
});

describe('get_vat_quarter and get_trial_balance', () => {
  it('get_vat_quarter gives the rounded return (B9) and what blocks closing; closing itself is no tool', async () => {
    const client = await connect(A, 'read');
    const q = await call<{ payableCents: number; roundingCents: number; canClose: boolean; vatReturn: { total: { exactCents: number; roundedCents: number } } }>(client, 'get_vat_quarter', { year: 2025, quarter: 1 });
    // 100,50 x 21% = 21,105 -> 21,11 exact; rounded down to 21 euro.
    expect(q).toMatchObject({ payableCents: 2100, roundingCents: -11, canClose: true, vatReturn: { total: { exactCents: 2111, roundedCents: 2100 } } });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).filter((n) => /close|closing/.test(n))).toEqual([]);
    await client.close();
  });

  it('get_trial_balance sums to 0 and shows only accounts of the token administration', async () => {
    const client = await connect(A, 'read');
    const tb = await call<{ items: { accountId: string; closingBalanceCents: number }[] }>(client, 'get_trial_balance', { year: 2025 });
    expect(tb.items.length).toBeGreaterThan(0);
    expect(tb.items.reduce((s, i) => s + i.closingBalanceCents, 0)).toBe(0);
    const bAccounts = new Set([await accountId(B.administrationId, '8000'), await accountId(B.administrationId, '1100')]);
    expect(tb.items.filter((i) => bAccounts.has(i.accountId))).toEqual([]);
    await client.close();
  });

  it('get_trial_balance and get_ledger_account_statement show the books before closing, or as booked (B236)', async () => {
    const t = await createTenant('MCP weergaven');
    await completeOnboarding(t.ctx, { legalForm: 'sole_proprietorship', vatPeriod: 'none' });
    const revenue = await accountId(t.administrationId, '8000');
    const bank = await accountId(t.administrationId, '1000');
    const client = await connect(t);
    const { tools } = await client.listTools();
    for (const name of ['get_trial_balance', 'get_ledger_account_statement']) expect(tools.find((x) => x.name === name)?.description, name).toMatch(/voor afsluiting.*as_booked/);
    for (const [date, cents] of [['2024-03-01', 10000], ['2025-03-01', 5000]] as const) {
      const draft = await createManualEntryDraft(t.ctx, { date, description: 'Omzet', lines: [{ ledgerAccountId: bank, amountCents: cents }, { ledgerAccountId: revenue, amountCents: -cents }] });
      await postManualEntry(t.ctx, { id: draft.id });
    }
    type Movement = { openingBalanceCents: number; closingBalanceCents: number };
    type View = { view: string; closingEntries: { description: string }[]; earlierYearsResult: Movement | null };
    /** The view, the opening and closing balance of revenue on the trial balance (the same as on the card), and the row of earlier years. */
    const shown = async (year: number, view?: string) => {
      const args = { year, ...(view ? { view } : {}) };
      const tb = await call<View & { items: (Movement & { accountId: string })[] }>(client, 'get_trial_balance', args);
      const card = await call<View & Movement>(client, 'get_ledger_account_statement', { ledger_account_id: revenue, ...args });
      const row = tb.items.find((i) => i.accountId === revenue)!;
      expect([card.view, card.openingBalanceCents, card.closingBalanceCents, card.closingEntries]).toEqual([tb.view, row.openingBalanceCents, row.closingBalanceCents, tb.closingEntries]);
      return { view: tb.view, revenue: [row.openingBalanceCents, row.closingBalanceCents], earlier: tb.earlierYearsResult?.closingBalanceCents ?? null, left: tb.closingEntries.map((e) => e.description) };
    };
    expect(await shown(2025)).toEqual({ view: 'before_closing', revenue: [0, -5000], earlier: -10000, left: [] });
    expect(await shown(2025, 'as_booked')).toEqual({ view: 'as_booked', revenue: [-10000, -15000], earlier: null, left: [] });
    await closeFiscalYear(t.ctx, { year: 2024 });
    expect(await shown(2024)).toEqual({ view: 'before_closing', revenue: [0, -10000], earlier: null, left: ['Afsluiting boekjaar 2024'] });
    expect(await shown(2024, 'as_booked')).toEqual({ view: 'as_booked', revenue: [0, 0], earlier: null, left: [] });
    expect(await shown(2025)).toEqual({ view: 'before_closing', revenue: [0, -5000], earlier: null, left: [] });
    await callError(client, 'get_trial_balance', { year: 2024, view: 'anders' });
    await client.close();
  });
});
