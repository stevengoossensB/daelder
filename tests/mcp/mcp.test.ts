import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_MANIFEST, type ToolName } from '../../src/mcp/tool-manifest';
import { asOwner, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken, signWithForeignKey } from '../helpers/tokens';

let server: Awaited<ReturnType<typeof startAppServer>>;
let A: Awaited<ReturnType<typeof createTenant>>;
let B: Awaited<ReturnType<typeof createTenant>>;

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

function rawPost(token: string | undefined, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) {
  return fetch(`${server.url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  server = await startAppServer();
  A = await createTenant('MCP A BV');
  B = await createTenant('MCP B BV');
  await asOwner(`update ledger_accounts set name = 'Alleen in B' where administration_id = $1 and code = '4900'`, [B.administrationId]);
});

afterAll(async () => {
  await server?.close();
});

describe('MCP endpoint with the real client', () => {
  it('answers tools/list with exactly the tools of the manifest', async () => {
    const client = await connect(await signAccessToken({ userId: A.userId, administrationId: A.administrationId }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(TOOL_MANIFEST).sort());
    for (const t of tools) {
      const spec = TOOL_MANIFEST[t.name as ToolName];
      expect(t.annotations?.readOnlyHint, t.name).toBe(spec.access === 'read');
      expect(JSON.stringify(t.inputSchema)).not.toMatch(/administration/);
      if (spec.access === 'write') expect((t.inputSchema as { required?: string[] }).required, t.name).toContain('idempotency_key');
    }
    await client.close();
  });

  it('the manifest matches the tool table of PLAN.md 8 for every phase it covers', () => {
    const plan = readFileSync(path.resolve(import.meta.dirname, '../../PLAN.md'), 'utf8');
    const planned = new Map<string, { phase: number; access: 'read' | 'write' }>();
    for (const row of plan.matchAll(/^\|\s*(\d+)\s*\|([^|]*)\|([^|]*)\|\s*$/gm)) {
      const phase = Number(row[1]);
      for (const [column, access] of [[row[2], 'read'], [row[3], 'write']] as const) {
        for (const m of (column ?? '').matchAll(/`([a-z_]+)`/g)) planned.set(m[1]!, { phase, access });
      }
    }
    expect(planned.size).toBeGreaterThan(30);
    for (const [name, spec] of Object.entries(TOOL_MANIFEST)) expect(planned.get(name), name).toEqual(spec);
    const covered = Math.max(...Object.values(TOOL_MANIFEST).map((t) => t.phase));
    const due = [...planned].filter(([, p]) => p.phase <= covered).map(([n]) => n).sort();
    expect(Object.keys(TOOL_MANIFEST).sort()).toEqual(due);
  });

  it('get_administration returns the administration from the token', async () => {
    const client = await connect(await signAccessToken({ userId: A.userId, administrationId: A.administrationId }));
    const res = await client.callTool({ name: 'get_administration', arguments: {} });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ id: A.administrationId, name: 'MCP A BV', legalForm: 'sole_proprietorship' });
    await client.close();
  });

  it('list_ledger_accounts and list_vat_codes read the seeded schema, with paging', async () => {
    const client = await connect(await signAccessToken({ userId: A.userId, administrationId: A.administrationId, scope: 'read' }));
    const accounts = await client.callTool({ name: 'list_ledger_accounts', arguments: {} });
    const items = (accounts.structuredContent as { items: { code: string }[] }).items;
    expect(items).toHaveLength(41);
    const first = await client.callTool({ name: 'list_vat_codes', arguments: { limit: 10 } });
    const p1 = first.structuredContent as { items: { code: string }[]; nextCursor: string };
    expect(p1.items).toHaveLength(10);
    const second = await client.callTool({ name: 'list_vat_codes', arguments: { limit: 10, cursor: p1.nextCursor } });
    const p2 = second.structuredContent as { items: { code: string; invoiceNote: string | null }[]; nextCursor: string | null };
    expect(p2.items).toHaveLength(4);
    expect(p2.items.find((c) => c.code === 'VVRIJ')?.invoiceNote).toBe('Vrijgesteld van btw');
    expect(p2.nextCursor).toBeNull();
    await client.close();
  });
});

describe('MCP authorization', () => {
  it('401 without token, with an RFC 9728 challenge', async () => {
    const res = await rawPost(undefined);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/resource_metadata=/);
  });

  it('the real client fails to connect without token', async () => {
    const client = new Client({ name: 't', version: '1' });
    await expect(client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)))).rejects.toThrow();
  });

  it('401 with an expired token', async () => {
    const res = await rawPost(await signAccessToken({ userId: A.userId, administrationId: A.administrationId, expiresInSeconds: -60 }));
    expect(res.status).toBe(401);
  });

  it('401 with a token signed by another key', async () => {
    const res = await rawPost(await signWithForeignKey({ userId: A.userId, administrationId: A.administrationId }));
    expect(res.status).toBe(401);
  });

  it('401 with a token for another audience', async () => {
    const res = await rawPost(await signAccessToken({ userId: A.userId, administrationId: A.administrationId, audience: 'https://elsewhere.example/mcp' }));
    expect(res.status).toBe(401);
  });

  it('401 with a token of another issuer', async () => {
    const res = await rawPost(await signAccessToken({ userId: A.userId, administrationId: A.administrationId, issuer: 'https://evil.example' }));
    expect(res.status).toBe(401);
  });

  it('401 with a token that is not bound to an administration', async () => {
    const res = await rawPost(await signAccessToken({ userId: A.userId }));
    expect(res.status).toBe(401);
  });

  it('403 insufficient_scope without the read scope', async () => {
    const res = await rawPost(await signAccessToken({ userId: A.userId, administrationId: A.administrationId, scope: 'write' }));
    expect(res.status).toBe(403);
    expect(res.headers.get('www-authenticate')).toMatch(/insufficient_scope/);
  });

  it('a valid token is accepted on the raw endpoint', async () => {
    const res = await rawPost(await signAccessToken({ userId: A.userId, administrationId: A.administrationId }));
    expect(res.status).toBe(200);
  });

  it('the issued test token looks like a Better Auth access token', async () => {
    const claims = decodeJwt(await signAccessToken({ userId: A.userId, administrationId: A.administrationId }));
    expect(claims).toMatchObject({ sub: A.userId, administration_id: A.administrationId, aud: `${server.url}/mcp` });
  });
});

describe('MCP tenant isolation: a token of A never reads B', () => {
  it('every read tool with token A returns only A', async () => {
    const client = await connect(await signAccessToken({ userId: A.userId, administrationId: A.administrationId }));
    const adm = await client.callTool({ name: 'get_administration', arguments: {} });
    expect((adm.structuredContent as { id: string }).id).toBe(A.administrationId);
    const accounts = await client.callTool({ name: 'list_ledger_accounts', arguments: { include_archived: true } });
    const all = (accounts.structuredContent as { items: { id: string; name: string }[] }).items;
    expect(all.find((a) => a.name === 'Alleen in B')).toBeUndefined();
    const bIds = (await asOwner<{ id: string }>('select id from ledger_accounts where administration_id = $1', [B.administrationId])).rows.map((r) => r.id);
    expect(all.filter((a) => bIds.includes(a.id))).toEqual([]);
    const codes = await client.callTool({ name: 'list_vat_codes', arguments: { include_archived: true } });
    const bCodes = (await asOwner<{ id: string }>('select id from vat_codes where administration_id = $1', [B.administrationId])).rows.map((r) => r.id);
    expect((codes.structuredContent as { items: { id: string }[] }).items.filter((c) => bCodes.includes(c.id))).toEqual([]);
    await client.close();
  });

  it('tool input cannot select another administration', async () => {
    const client = await connect(await signAccessToken({ userId: A.userId, administrationId: A.administrationId }));
    const res = await client.callTool({ name: 'get_administration', arguments: { administration_id: B.administrationId } as Record<string, unknown> });
    if (!res.isError) expect((res.structuredContent as { id: string }).id).toBe(A.administrationId);
    else expect(JSON.stringify(res.content)).not.toContain('MCP B BV');
    await client.close();
  });

  it('a token of user A claiming administration B is refused (no membership)', async () => {
    const client = await connect(await signAccessToken({ userId: A.userId, administrationId: B.administrationId }));
    for (const name of ['get_administration', 'list_ledger_accounts', 'list_vat_codes']) {
      const res = await client.callTool({ name, arguments: {} });
      expect(res.isError, name).toBe(true);
      expect(JSON.stringify(res.content)).toMatch(/forbidden/);
      expect(JSON.stringify(res)).not.toContain('MCP B BV');
    }
    await client.close();
  });

  it('a removed membership stops a still valid token', async () => {
    const C = await createTenant('MCP C BV');
    const client = await connect(await signAccessToken({ userId: C.userId, administrationId: C.administrationId }));
    expect((await client.callTool({ name: 'get_administration', arguments: {} })).isError).toBeFalsy();
    await asOwner('delete from memberships where user_id = $1', [C.userId]);
    expect((await client.callTool({ name: 'get_administration', arguments: {} })).isError).toBe(true);
    await client.close();
  });
});

describe('route', () => {
  it('/mcp only answers POST (GET and DELETE give 405 from Next.js)', async () => {
    const route = await import('../../src/app/mcp/route');
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k))).toEqual(['POST']);
  });
});
