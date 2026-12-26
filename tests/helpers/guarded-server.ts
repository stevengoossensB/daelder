import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { POST as upload } from '../../src/app/api/uploads/route';
import { handleAuthRequest } from '../../src/lib/auth-http';
import { getAuth } from '../../src/lib/auth';
import { ProxyTrust, parseTrustedProxies } from '../../src/lib/client-ip';
import { installHttpGuard, removeHttpGuard } from '../../src/lib/http-guard';
import { handleMcpPost } from '../../src/mcp/http';

export interface Seen {
  /** Bytes of request bodies that reached this server's memory. */
  read: number;
  /** Requests that passed the guard, with their headers as Next.js would see them. */
  passed: { url: string; headers: http.IncomingHttpHeaders }[];
}

/** The real route handlers behind the real guard, with streaming bodies as in Next.js. */
export async function startGuardedServer(opts: { trustedProxies?: string; appUrl?: string } = {}): Promise<{ url: string; seen: Seen; close: () => Promise<void> }> {
  const appUrl = opts.appUrl ?? process.env.APP_URL ?? '';
  installHttpGuard({
    appUrl,
    dev: false,
    trust: new ProxyTrust(parseTrustedProxies(opts.trustedProxies)),
    sessionUser: async (cookie) => (await getAuth().api.getSession({ headers: new Headers({ cookie }) }))?.user.id ?? null,
  });
  const seen: Seen = { read: 0, passed: [] };
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    seen.passed.push({ url: req.url ?? '', headers: { ...req.headers } });
    const count = async function* () {
      for await (const chunk of req) {
        seen.read += (chunk as Buffer).length;
        yield new Uint8Array(chunk as Buffer);
      }
    };
    const request = new Request(new URL(req.url ?? '/', appUrl), {
      method: req.method,
      headers: Object.entries(req.headers).flatMap(([k, v]) => (v === undefined ? [] : [[k, Array.isArray(v) ? v.join(', ') : v] as [string, string]])),
      ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: Readable.toWeb(Readable.from(count())) as ReadableStream, duplex: 'half' }),
    });
    const { pathname } = new URL(request.url);
    const response = pathname.startsWith('/api/auth/') || pathname.startsWith('/.well-known/') ? await handleAuthRequest(request) : pathname === '/mcp' ? await handleMcpPost(request) : pathname === '/api/uploads' ? await upload(request) : new Response('page');
    for (const [k, v] of response.headers) if (k !== 'set-cookie') res.setHeader(k, v);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) res.setHeader('set-cookie', cookies);
    res.writeHead(response.status);
    res.end(Buffer.from(await response.arrayBuffer()));
  };
  const server = http.createServer((req, res) => {
    // A client that broke off gets no answer; anything else is a mistake.
    handle(req, res).catch((e: unknown) => {
      if (!req.destroyed) throw e;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    close: async () => {
      removeHttpGuard();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
