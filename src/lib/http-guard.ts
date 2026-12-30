import { randomBytes } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { BusyError, inRequestTurn } from '@/db/turns';
import { languageFromCookies } from '@/i18n/languages';
import { ProxyTrust, cleanAddress, isPrivateAddress, parseTrustedProxies, requestStorage, resolveClientIp } from './client-ip';
import { addressKey, consume } from './rate-limit';
import { securityHeaders } from './security-headers';
import { reportProxy } from './system-notices';

/**
 * Runs before Next.js on every request (PLAN.md fase 8), installed by src/instrumentation.ts. It works on
 * the connection itself, which no Next.js proxy or route can see:
 *
 * - the visitor's address, from the socket and the trusted proxies only;
 * - the security headers;
 * - large requests to pages (server actions) without a session, refused before they are read. Next.js
 *   itself would take in the whole upload before the action can look for a session. With a session they wait
 *   for their turn (db/turns.ts).
 *
 * The routes under /api and /mcp read their own bodies, with their own limits.
 */

/** More than any form without a file needs. */
export const ANONYMOUS_BODY_BYTES = 64 * 1024;

/** How long a client may go on sending after it was answered. */
const LINGER_MS = 5000;

export interface GuardOptions {
  appUrl: string;
  trust: ProxyTrust;
  dev: boolean;
  /** The id of the signed-in user these cookies belong to. */
  sessionUser: (cookie: string) => Promise<string | null>;
}

/** Route handlers that limit the body themselves. A server action cannot run on these paths. */
const OWN_LIMIT = /^\/(mcp|api\/uploads|api\/expertm|api\/auth\/.+)$/;

function refuse(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): false {
  res.writeHead(status, { 'content-type': 'text/plain', ...headers });
  res.end(message);
  return false;
}

/** Waits for a turn for this large request, and keeps it until the request is answered or broken off. */
function takeTurn(userId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  return new Promise((resolve, reject) => {
    inRequestTurn(userId, { length: req.headers['content-length'], chunked: req.headers['transfer-encoding'] !== undefined }, () => {
      resolve();
      return new Promise<void>((done) => {
        if (res.destroyed) done();
        else res.once('close', done);
      });
    }).catch(reject);
  });
}

/** Prepares the request and answers what is refused. Returns whether Next.js may handle it. */
async function guard(req: IncomingMessage, res: ServerResponse, o: GuardOptions): Promise<{ pass: boolean; ip: string | null }> {
  // Resolved like a browser does, so that `/api/../inkoop` counts as the page it leads to.
  const url = URL.canParse(req.url ?? '/', 'http://localhost') ? new URL(req.url ?? '/', 'http://localhost') : null;
  if (!url) return { pass: refuse(res, 400, 'Bad request'), ip: null };

  // Node throws away what is still sent after the answer; not for longer than this.
  res.once('finish', () => {
    if (req.complete) return;
    const timer = setTimeout(() => req.socket.destroy(), LINGER_MS);
    req.once('close', () => clearTimeout(timer));
  });

  // Daelder shows no images through this Next.js route, and every request to it writes a line in the log.
  if (url.pathname === '/_next/image') return { pass: refuse(res, 404, 'Not found'), ip: null };

  const peer = req.socket.remoteAddress;
  const forwarded = req.headers['x-forwarded-for'] as string | undefined;
  if (forwarded) await o.trust.prepare(peer);
  const ip = resolveClientIp(peer, forwarded, (a) => o.trust.trusts(a));
  const direct = cleanAddress(peer);
  // After a server action that redirects, Next.js fetches the next page from itself, with this header copied.
  const ownRequest = req.headers.rsc !== undefined && (direct === '::1' || direct?.startsWith('127.'));
  // A visitor from the internet is never proposed as a proxy.
  if (forwarded && direct && isPrivateAddress(direct) && !ownRequest) reportProxy(direct, o.trust.trusts(direct));
  // From here on the header holds one address that was established here. Better Auth and Next.js read it.
  if (ip) req.headers['x-forwarded-for'] = ip;
  else delete req.headers['x-forwarded-for'];

  const nonce = randomBytes(16).toString('base64');
  const headers = securityHeaders({ pathname: url.pathname, nonce, appUrl: o.appUrl, dev: o.dev });
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  req.headers['content-security-policy'] = headers['content-security-policy'];
  delete req.headers['content-security-policy-report-only'];
  req.headers['x-nonce'] = nonce;

  // Only when the address is written exactly like that: anything else is not certain to end up at that route.
  const ownLimit = OWN_LIMIT.test(url.pathname) && req.url!.split('?')[0] === url.pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD' && !ownLimit) {
    const length = req.headers['content-length'];
    // Browsers always send a length with a form; without one the size is unknown until it is too late.
    const large = req.headers['transfer-encoding'] !== undefined || Number(length ?? 0) > ANONYMOUS_BODY_BYTES;
    if (large) {
      const wait = consume('largeRequest', addressKey(ip));
      if (wait) return { pass: refuse(res, 429, 'Te veel verzoeken. Probeer het later opnieuw.', { 'retry-after': String(wait) }), ip };
      const userId = req.headers.cookie ? await o.sessionUser(req.headers.cookie) : null;
      if (!userId) {
        // The form in the browser follows this to the login page, like after requireSession().
        if (req.headers['next-action']) return { pass: refuse(res, 303, '', { location: '/login', 'x-action-redirect': '/login;push' }), ip };
        return { pass: refuse(res, 413, 'Log eerst in.'), ip };
      }
      try {
        await takeTurn(userId, req, res);
      } catch (e) {
        if (!(e instanceof BusyError)) throw e;
        return { pass: refuse(res, 429, e.message, { 'retry-after': '5' }), ip };
      }
      // The visitor left while waiting.
      if (res.destroyed) return { pass: false, ip };
    }
  }
  return { pass: true, ip };
}

const g = globalThis as unknown as { __daelderGuard?: GuardOptions; __daelderGuardInstalled?: boolean };

/** Puts the guard in front of every http server of this process. Safe to call again. */
export function installHttpGuard(options: GuardOptions): void {
  g.__daelderGuard = options;
  if (g.__daelderGuardInstalled) return;
  g.__daelderGuardInstalled = true;
  const emit = http.Server.prototype.emit as (this: http.Server, event: string | symbol, ...args: unknown[]) => boolean;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]): boolean {
    const o = g.__daelderGuard;
    if (event !== 'request' || !o) return emit.call(this, event, ...args);
    const [req, res] = args as [IncomingMessage, ServerResponse];
    guard(req, res, o).then(
      ({ pass, ip }) => {
        if (pass) requestStorage().run({ ip, language: languageFromCookies(req.headers.cookie) }, () => emit.call(this, event, req, res));
      },
      (e: unknown) => {
        console.error('Request refused:', e);
        if (!res.headersSent) refuse(res, 500, 'Internal Server Error');
      },
    );
    return true;
  };
}

/** Stops guarding (tests). */
export function removeHttpGuard(): void {
  g.__daelderGuard = undefined;
}

export function guardFromEnvironment(sessionUser: GuardOptions['sessionUser']): GuardOptions {
  const config = parseTrustedProxies(process.env.TRUSTED_PROXIES);
  if (config.invalid.length) console.warn(`TRUSTED_PROXIES: ignored ${config.invalid.join(', ')}. Use addresses, ranges of at least /8, host names or "gateway".`);
  return { appUrl: process.env.APP_URL ?? '', trust: new ProxyTrust(config), dev: process.env.NODE_ENV !== 'production', sessionUser };
}
