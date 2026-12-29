import '../helpers/storage';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTenant } from '../helpers/db';
import { startFakeVies } from '../helpers/fake-vies';
import { startAppServer } from '../helpers/http-server';
import { callTool, connectMcp, toolError } from '../helpers/mcp';
import { germanCustomer } from '../helpers/sales';

// BE75: a VAT number in VIES with the real MCP client.

let server: Awaited<ReturnType<typeof startAppServer>>;
let vies: Awaited<ReturnType<typeof startFakeVies>>;
beforeAll(async () => {
  vies = await startFakeVies();
  process.env.VIES_URL = vies.url;
  server = await startAppServer();
});
afterAll(async () => {
  delete process.env.VIES_URL;
  await server?.close();
  await vies?.close();
});

it('checks a number, keeps the answer and says when VIES does not answer, only in its own administration', async () => {
  const T = await createTenant('MCP VIES');
  const c = await germanCustomer(T.ctx);
  vies.state.numbers.set('DE123456789', { name: 'Kunde GmbH', address: '---' });
  const args = { contact_id: c.id, idempotency_key: 'a' };

  const reader = await connectMcp(server.url, T);
  expect(await toolError(reader, 'check_vat_number', args)).toMatch(/insufficient.scope/i);
  expect(await callTool(reader, 'get_vat_number_status', { contact_id: c.id })).toMatchObject({ state: 'none', checks: [] });
  await reader.close();
  const other = await connectMcp(server.url, await createTenant('MCP VIES ander'), 'read write');
  expect(await toolError(other, 'check_vat_number', args)).toMatch(/niet gevonden/);
  expect(await toolError(other, 'get_vat_number_status', { contact_id: c.id })).toMatch(/niet gevonden/);
  await other.close();

  const client = await connectMcp(server.url, T, 'read write');
  const checked = await callTool(client, 'check_vat_number', args);
  expect(checked).toMatchObject({ state: 'valid', checks: [{ name: 'Kunde GmbH', address: null }] });
  expect(await callTool(client, 'check_vat_number', args)).toEqual(checked);
  vies.state.problem = 'MS_UNAVAILABLE';
  expect(await toolError(client, 'check_vat_number', { ...args, idempotency_key: 'b' })).toMatch(/niets bewaard/);
  expect(await callTool(client, 'get_vat_number_status', { contact_id: c.id })).toEqual(checked);
  await client.close();
});
