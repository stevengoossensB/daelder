import '../helpers/storage';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountId, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken } from '../helpers/tokens';

// Issue 19: a memoriaal draft has a version over MCP too. expected_version is optional, so existing
// clients keep working.

let server: Awaited<ReturnType<typeof startAppServer>>;
let client: Client;
let costs = '';

beforeAll(async () => {
  server = await startAppServer();
  const tenant = await createTenant('MCP Memoriaal versies');
  costs = await accountId(tenant.administrationId, '4200');
  const token = await signAccessToken({ userId: tenant.userId, administrationId: tenant.administrationId, scope: 'read write' });
  client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
});

afterAll(async () => {
  await server?.close();
});

type Draft = { id: string; version: string; description: string };

async function call(name: string, args: Record<string, unknown>) {
  return client.callTool({ name, arguments: args });
}

describe('memoriaal draft versions with the real MCP client', () => {
  it('refuses expected_version of an older draft and accepts a change without it', async () => {
    const created = (await call('create_manual_entry_draft', { date: '2026-05-01', description: 'Concept', lines: [{ ledger_account_id: costs, amount_cents: 100 }], idempotency_key: 'versie-1' })).structuredContent as Draft;
    expect(created.version).toEqual(expect.any(String));

    const first = await call('update_manual_entry_draft', { id: created.id, description: 'Eerste', expected_version: created.version, idempotency_key: 'versie-2' });
    expect(first.isError).toBeFalsy();
    const stale = await call('update_manual_entry_draft', { id: created.id, description: 'Tweede', expected_version: created.version, idempotency_key: 'versie-3' });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale.content)).toContain('intussen ergens anders gewijzigd');

    const without = await call('update_manual_entry_draft', { id: created.id, description: 'Zonder versie', idempotency_key: 'versie-4' });
    expect((without.structuredContent as Draft).description).toBe('Zonder versie');
  });
});
