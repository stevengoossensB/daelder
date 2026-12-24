import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { resetEnvForTests } from '../../src/env';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { signAccessToken } from '../helpers/tokens';

// In the Docker image the app listens on another port than the one in APP_URL, so the server cannot
// reach itself on its public address. Nothing listens on APP_URL in this file.
const publicUrl = new URL(process.env.APP_URL ?? '');
const internalUrl = `http://127.0.0.1:${Number(publicUrl.port) + 200}`;
let server: Awaited<ReturnType<typeof startAppServer>>;

beforeAll(async () => {
  process.env.INTERNAL_APP_URL = internalUrl;
  resetEnvForTests();
  server = await startAppServer(internalUrl);
});

afterAll(async () => {
  await server?.close();
  delete process.env.INTERNAL_APP_URL;
  resetEnvForTests();
});

it('verifies a token when the public address is not reachable from the server itself', async () => {
  const tenant = await createTenant('MCP Poort BV');
  const token = await signAccessToken({ userId: tenant.userId, administrationId: tenant.administrationId });
  const client = new Client({ name: 'dossio-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const { tools } = await client.listTools();
  expect(tools.length).toBeGreaterThan(0);
  await client.close();
});
