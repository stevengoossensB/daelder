import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';
import { completeSeller, draft, dutchCustomer } from '../helpers/sales';

// BE74: recurring invoices with the real MCP client.

let server: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startAppServer();
});
afterAll(async () => {
  await server?.close();
});

it('repeats an invoice, prepares its draft and pauses it, only in its own administration', async () => {
  const T = await createTenant('MCP terugkerend');
  await completeSeller(T.ctx);
  const inv = await draft(T.ctx, (await dutchCustomer(T.ctx)).id);
  const args = { invoice_id: inv.id, interval_months: 1, next_date: today(), idempotency_key: 'maak' };

  const reader = await connectMcp(server.url, T);
  expect(await toolError(reader, 'create_recurring_invoice', args)).toMatch(/insufficient.scope/i);
  await reader.close();
  const other = await connectMcp(server.url, await createTenant('MCP terugkerend ander'), 'read write');
  expect(await toolError(other, 'create_recurring_invoice', args)).toMatch(/niet gevonden/);
  await other.close();

  const client = await connectMcp(server.url, T, 'read write');
  const r = await callTool<{ id: string }>(client, 'create_recurring_invoice', args);
  expect(await callTool(client, 'create_recurring_invoice', args)).toEqual(r);
  expect(await callTool(client, 'prepare_recurring_invoices', { idempotency_key: 'a' })).toEqual({ drafts: 1, problems: 0 });
  expect(await callTool(client, 'prepare_recurring_invoices', { idempotency_key: 'b' })).toEqual({ drafts: 0, problems: 0 });
  expect(await callTool(client, 'update_recurring_invoice', { id: r.id, status: 'paused', idempotency_key: 'c' })).toMatchObject({ status: 'paused' });
  expect(await callTool(client, 'list_recurring_invoices', {})).toMatchObject({ items: [{ id: r.id, status: 'paused', periods: [{ date: today(), status: 'draft', number: null }] }] });
  await client.close();
});
