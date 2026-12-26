import '../helpers/storage';
import http from 'node:http';
import net from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePools } from '../../src/db/pools';
import { inTurn } from '../../src/db/turns';
import { createRegistrationToken } from '../../src/lib/registration-tokens';
import { LIMITS, setRateLimitsForTests } from '../../src/lib/rate-limit';
import { resetNoticesForTests, systemNotices } from '../../src/lib/system-notices';
import { signUploadUrl } from '../../src/lib/upload-url';
import { authPool } from '../../src/db/pools';
import { SoftBrowser, createSoftPasskey } from '../helpers/authenticator';
import { createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { startGuardedServer } from '../helpers/guarded-server';
import { signAccessToken } from '../helpers/tokens';

type Server = Awaited<ReturnType<typeof startGuardedServer>>;
let server: Server;
/** /mcp fetches the signing keys from APP_URL. */
let app: Awaited<ReturnType<typeof startAppServer>>;

beforeAll(async () => {
  app = await startAppServer();
});
afterEach(async () => {
  await server.close();
  setRateLimitsForTests(undefined);
  resetNoticesForTests();
});
afterAll(async () => {
  await app.close();
  await closePools();
});

/** Sends chunks without content-length for as long as the server takes them. */
function stream(url: string, opts: { headers?: Record<string, string>; megabytes: number }): Promise<{ status: number; headers: http.IncomingHttpHeaders; sent: number }> {
  return new Promise((resolve, reject) => {
    let sent = 0;
    let answered = false;
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...opts.headers } }, (res) => {
      answered = true;
      res.resume();
      resolve({ status: res.statusCode ?? 0, headers: res.headers, sent });
    });
    req.on('error', (e) => (answered ? undefined : reject(e)));
    const chunk = Buffer.alloc(256 * 1024, 1);
    const push = () => {
      if (answered) return;
      if (sent >= opts.megabytes * 1024 * 1024) return void req.end();
      sent += chunk.length;
      req.write(chunk, () => setImmediate(push));
    };
    push();
  });
}

const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_administration', arguments: {} } });
const mcpHeaders = (token: string) => ({ authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' });

describe('security headers', () => {
  it('are on pages, the API and MCP, also on refusals', async () => {
    server = await startGuardedServer({ appUrl: 'https://boek.example.test' });
    for (const [path, init] of [['/', {}], ['/api/uploads', { method: 'POST' }], ['/mcp', { method: 'POST' }], ['/api/auth/get-session', {}], ['/inkoop', { method: 'POST', body: 'x'.repeat(100_000) }]] as [string, RequestInit][]) {
      const res = await fetch(server.url + path, init);
      expect(res.headers.get('content-security-policy'), path).toContain("frame-ancestors 'none'");
      expect(res.headers.get('x-frame-options'), path).toBe('DENY');
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('referrer-policy'), path).toBe('no-referrer');
      expect(res.headers.get('strict-transport-security'), path).toBe('max-age=31536000');
    }
  });

  it('give every page its own nonce, which Next.js reads from the request', async () => {
    server = await startGuardedServer();
    const nonces = [];
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${server.url}/`, { headers: { 'x-nonce': 'chosen-by-visitor', 'content-security-policy': "script-src 'nonce-chosen-by-visitor'" } });
      const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy') ?? '')?.[1];
      const seen = server.seen.passed.at(-1)!.headers;
      expect(seen['x-nonce']).toBe(nonce);
      expect(seen['content-security-policy']).toBe(res.headers.get('content-security-policy'));
      expect(res.headers.get('content-security-policy')).not.toMatch(/script-src[^;]*unsafe/);
      nonces.push(nonce);
    }
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  it('allow our own pages to show a stored file, and no HSTS on http', async () => {
    server = await startGuardedServer();
    const res = await fetch(`${server.url}/inkoop/123/bestand`);
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res.headers.has('strict-transport-security')).toBe(false);
  });
});

describe('a forged X-Forwarded-For', () => {
  const limit = LIMITS.uploadAddress.max;
  const hit = (forwarded: string) => fetch(`${server.url}/api/uploads`, { method: 'POST', headers: { 'x-forwarded-for': forwarded } }).then((r) => r.status);

  it('does not get around the limit when no proxy is trusted', async () => {
    server = await startGuardedServer();
    setRateLimitsForTests(true);
    for (let i = 0; i < limit; i++) expect(await hit(`198.51.100.${i % 250}`)).toBe(403);
    expect(await hit('198.51.100.251')).toBe(429);
    expect(await hit('127.0.0.1')).toBe(429);
    expect(server.seen.passed.at(-1)!.headers['x-forwarded-for']).toBe('127.0.0.1');
  });

  it('does not get around the limit behind a trusted proxy either, and visitors do not share a limit', async () => {
    server = await startGuardedServer({ trustedProxies: '127.0.0.1' });
    setRateLimitsForTests(true);
    // What a proxy makes of a request in which the visitor forged the header: it adds the real address.
    for (let i = 0; i < limit; i++) expect(await hit(`198.51.100.${i % 250}, 203.0.113.9`)).toBe(403);
    expect(await hit('198.51.100.251, 203.0.113.9')).toBe(429);
    expect(await hit('203.0.113.10')).toBe(403);
  });

  it('does not get around the limits of Better Auth', async () => {
    server = await startGuardedServer();
    setRateLimitsForTests(true);
    const statuses = new Set<number>();
    for (let i = 0; i <= LIMITS.registration.max; i++) {
      statuses.add((await fetch(`${server.url}/api/auth/passkey/generate-register-options`, { headers: { 'x-forwarded-for': `198.51.100.${i}` } })).status);
    }
    expect(statuses).toEqual(new Set([401, 429]));
  });

  it('ends up as the real address in the session', async () => {
    server = await startGuardedServer({ trustedProxies: '127.0.0.1' });
    const { userId } = await createTenant('Adres');
    const browser = new SoftBrowser(process.env.APP_URL ?? '', server.url, { 'x-forwarded-for': '1.1.1.1, 203.0.113.44' });
    const passkey = createSoftPasskey();
    expect((await browser.register(passkey, await createRegistrationToken(authPool(), userId))).status).toBe(200);
    expect((await browser.signIn(passkey)).status).toBe(200);
    const r = await authPool().query<{ ip_address: string }>('select ip_address from auth.sessions where user_id = $1', [userId]);
    expect(r.rows).toEqual([{ ip_address: '203.0.113.44' }]);
  });

  it('is reported when it comes from a proxy that is not trusted', async () => {
    server = await startGuardedServer();
    // Next.js asking itself for the page after a server action is not a proxy.
    await fetch(server.url, { headers: { 'x-forwarded-for': '203.0.113.9', rsc: '1' } });
    expect(await systemNotices({ APP_URL: 'https://boek.example.test' })).toEqual([]);
    await fetch(server.url, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    const [notice] = await systemNotices({ APP_URL: 'https://boek.example.test' });
    expect(notice).toMatchObject({ code: 'untrusted_proxy' });
    expect(notice!.message).toContain('TRUSTED_PROXIES=127.0.0.1');
  });
});

describe('large requests', () => {
  it('somebody who keeps sending after the answer is cut off', async () => {
    server = await startGuardedServer();
    const socket = net.connect(Number(new URL(server.url).port), '127.0.0.1');
    socket.write('POST /inkoop HTTP/1.1\r\nhost: x\r\ntransfer-encoding: chunked\r\n\r\n');
    const started = Date.now();
    const timer = setInterval(() => socket.write('1\r\nx\r\n'), 100);
    await new Promise<void>((resolve) => socket.on('error', () => undefined).on('close', () => resolve()));
    clearInterval(timer);
    expect(Date.now() - started).toBeLessThan(8000);
    expect(server.seen.passed).toEqual([]);
  });

  it('a server action without a session is refused before it is read', async () => {
    server = await startGuardedServer();
    const action = await stream(`${server.url}/inkoop`, { headers: { 'next-action': 'abc' }, megabytes: 50 });
    expect(action).toMatchObject({ status: 303, headers: { 'x-action-redirect': '/login;push' } });
    expect(action.sent).toBeLessThan(20 * 1024 * 1024);
    const form = await stream(`${server.url}/inkoop`, { headers: { cookie: 'better-auth.session_token=made-up' }, megabytes: 50 });
    expect(form.status).toBe(413);
    // Written differently, the address of a route with its own limit does not get around this.
    for (const path of ['/mcp/', '/api/../inkoop', '//x/api/uploads', '/inkoop?/api/uploads']) expect((await stream(server.url + path, { megabytes: 1 })).status, path).toBe(413);
    expect(server.seen).toEqual({ read: 0, passed: [] });
    // Small ones do reach the app, which looks for the session itself.
    expect((await fetch(`${server.url}/inkoop`, { method: 'POST', body: 'small' })).status).toBe(200);
  });

  it('a server action with a session is passed on', async () => {
    server = await startGuardedServer();
    const { userId } = await createTenant('Groot');
    const browser = new SoftBrowser(process.env.APP_URL ?? '', server.url);
    const passkey = createSoftPasskey();
    await browser.register(passkey, await createRegistrationToken(authPool(), userId));
    await browser.signIn(passkey);
    const cookie = [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    expect((await stream(`${server.url}/inkoop`, { headers: { cookie }, megabytes: 1 })).status).toBe(200);
  });

  it('an upload without a length stops when it is too large', async () => {
    server = await startGuardedServer();
    const { userId, administrationId } = await createTenant('Upload');
    const signed = new URL(signUploadUrl({ userId, administrationId }).url);
    const res = await stream(`${server.url}${signed.pathname}${signed.search}`, { megabytes: 200 });
    expect(res.status).toBe(413);
    await new Promise((r) => setTimeout(r, 500));
    // 20 MB is read, and at most as much again thrown away so that the client sees the answer.
    expect(server.seen.read).toBeLessThan(45 * 1024 * 1024);
    // Without a valid link nothing is read at all.
    const before = server.seen.read;
    expect((await stream(`${server.url}/api/uploads`, { megabytes: 5 })).status).toBe(403);
    expect(server.seen.read - before).toBeLessThan(1024 * 1024);
  });

  it('reads at most four large requests of one user at the same time, on every route', async () => {
    server = await startGuardedServer();
    const { userId, administrationId } = await createTenant('Veel');
    const other = await createTenant('Weinig');
    const token = await signAccessToken({ userId, administrationId });
    const signed = new URL(signUploadUrl({ userId, administrationId }).url);
    // Requests that send 4 of their 5 MB and then stop.
    const MB = 1024 * 1024;
    const open = (path: string, headers: Record<string, string>) => {
      const req = http.request(`${server.url}${path}`, { method: 'POST', headers: { ...headers, 'content-length': String(5 * 1024 * 1024) } });
      req.on('error', () => undefined);
      req.write(Buffer.alloc(4 * MB, 32));
      return req;
    };
    const mcp = Array.from({ length: 3 }, () => open('/mcp', mcpHeaders(token)));
    const uploads = Array.from({ length: 5 }, () => open(`${signed.pathname}${signed.search}`, {}));
    await vi.waitFor(() => expect(server.seen.read).toBeGreaterThanOrEqual(16 * MB), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 500));
    // All of four requests; of the others only what a stream takes in by itself.
    expect(server.seen.read).toBeLessThan(21 * MB);

    // Small requests of this user, and everything of the others, go on.
    const small = await fetch(`${server.url}/mcp`, { method: 'POST', headers: mcpHeaders(token), body: rpc });
    expect(small.status).toBe(200);
    const theirs = await fetch(`${server.url}/mcp`, { method: 'POST', headers: mcpHeaders(await signAccessToken({ userId: other.userId, administrationId: other.administrationId })), body: rpc + ' '.repeat(400_000) });
    expect(theirs.status).toBe(200);

    // Broken off requests give their place back.
    for (const r of [...mcp, ...uploads]) r.destroy();
    const large = await fetch(`${server.url}/mcp`, { method: 'POST', headers: mcpHeaders(token), body: rpc + ' '.repeat(400_000) });
    expect(large.status).toBe(200);
  });

  it('a large request to a page keeps its turn until it is answered', async () => {
    server = await startGuardedServer();
    const { userId } = await createTenant('Pagina');
    const browser = new SoftBrowser(process.env.APP_URL ?? '', server.url);
    const passkey = createSoftPasskey();
    await browser.register(passkey, await createRegistrationToken(authPool(), userId));
    await browser.signIn(passkey);
    const cookie = [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const post = () => {
      const req = http.request(`${server.url}/inkoop`, { method: 'POST', headers: { cookie, 'content-length': String(5 * 1024 * 1024) } });
      req.on('error', () => undefined);
      req.write('x');
      return req;
    };
    const releases: (() => void)[] = [];
    const hold = () => inTurn(`request:${userId}`, 4, () => new Promise<void>((r) => releases.push(r)));
    const pages = () => server.seen.passed.filter((p) => p.url === '/inkoop').length;
    const held = [hold(), hold(), hold(), hold()];
    const waiting = post();
    await new Promise((r) => setTimeout(r, 300));
    expect(pages()).toBe(0);
    held.push(hold());
    releases[0]!();
    await vi.waitFor(() => expect(pages()).toBe(1));
    // Its place went to the next in line once it was answered.
    await vi.waitFor(() => expect(releases).toHaveLength(5));
    // One that leaves while it waits never reaches the page.
    const gone = post();
    await new Promise((r) => setTimeout(r, 300));
    gone.destroy();
    await new Promise((r) => setTimeout(r, 100));
    for (const r of releases) r();
    await Promise.all(held);
    await new Promise((r) => setTimeout(r, 200));
    expect(pages()).toBe(1);
    waiting.destroy();
  });

  it('/mcp reads nothing before the token is checked, and at most 10 MB after', async () => {
    server = await startGuardedServer();
    const { userId, administrationId } = await createTenant('MCP');
    expect((await stream(`${server.url}/mcp`, { megabytes: 5 })).status).toBe(401);
    expect(server.seen.read).toBeLessThan(1024 * 1024);
    const token = await signAccessToken({ userId, administrationId });
    expect((await stream(`${server.url}/mcp`, { headers: mcpHeaders(token), megabytes: 100 })).status).toBe(413);
    await new Promise((r) => setTimeout(r, 500));
    expect(server.seen.read).toBeLessThan(25 * 1024 * 1024);
    const ok = await fetch(`${server.url}/mcp`, { method: 'POST', headers: mcpHeaders(token), body: rpc });
    expect(ok.status).toBe(200);
  });

  it('sign-in requests have a small limit', async () => {
    server = await startGuardedServer();
    expect((await stream(`${server.url}/api/auth/oauth2/token`, { megabytes: 5 })).status).toBe(413);
  });
});

describe('limits per user', () => {
  it('/mcp counts per user, whatever the address', async () => {
    server = await startGuardedServer({ trustedProxies: '127.0.0.1' });
    setRateLimitsForTests(true);
    const [a, b] = [await createTenant('Een'), await createTenant('Twee')];
    const call = async (t: { userId: string; administrationId: string }, i: number, token: string) =>
      (await fetch(`${server.url}/mcp`, { method: 'POST', headers: { ...mcpHeaders(token), 'x-forwarded-for': `198.51.${i >> 8}.${i & 255}` }, body: '{}' })).status;
    const [tokenA, tokenB] = [await signAccessToken(a), await signAccessToken(b)];
    for (let i = 0; i < LIMITS.mcpUser.max; i++) expect(await call(a, i, tokenA)).not.toBe(429);
    expect(await call(a, 9999, tokenA)).toBe(429);
    expect(await call(b, 9999, tokenB)).not.toBe(429);
  });
});
