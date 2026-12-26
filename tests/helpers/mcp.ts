import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { signAccessToken } from './tokens';

/** The real MCP client against a running server, for the tests of the tools. */

export async function connectMcp(url: string, t: { userId: string; administrationId: string }, scope = 'read'): Promise<Client> {
  const token = await signAccessToken({ userId: t.userId, administrationId: t.administrationId, scope });
  const client = new Client({ name: 'daelder-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

export async function callTool<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  if (res.isError) throw new Error(JSON.stringify(res.content));
  return res.structuredContent as T;
}

/** The text of the error, or null when the tool worked. */
export async function toolError(client: Client, name: string, args: Record<string, unknown>): Promise<string | null> {
  const res = await client.callTool({ name, arguments: args }).catch((e: unknown) => ({ isError: true, content: String(e) }));
  return res.isError ? JSON.stringify(res.content) : null;
}
