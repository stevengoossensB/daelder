import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_MANIFEST } from '../../src/mcp/tool-manifest';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken } from '../helpers/tokens';

// PLAN.md 8: the XAF import and the start with an opening balance (issue #36) are not available via MCP (UI only).

const IMPORT_TOOL = /xaf|auditfile|ledger_import|ledger_file|import_ledger|import_xaf|opening_balance|opening_invoice|beginbalans/i;
/** Belgium: makes only a draft from the filed annual accounts (BE33), and is there since before the start with an opening balance. */
const BELGIAN_DRAFT = 'create_opening_balance_draft';
let server: Awaited<ReturnType<typeof startAppServer>>;

beforeAll(async () => {
  server = await startAppServer();
});

afterAll(async () => {
  await server?.close();
});

describe('XAF import and opening balance via MCP', () => {
  it('has no tool in the manifest or in tools/list', async () => {
    expect(Object.keys(TOOL_MANIFEST).filter((n) => n !== BELGIAN_DRAFT && IMPORT_TOOL.test(n))).toEqual([]);
    const t = await createTenant('MCP XAF');
    const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope: 'read write' });
    const client = new Client({ name: 'daelder-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.map((x) => x.name).filter((n) => n !== BELGIAN_DRAFT).filter((n) => IMPORT_TOOL.test(n) || (/import/.test(n) && !/bank/.test(n)))).toEqual([]);
    expect(tools.map((x) => x.description ?? '').filter((d) => /auditfile|XAF/i.test(d))).toEqual([]);
    await client.close();
  });
});
