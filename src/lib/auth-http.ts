import { getAuth } from '@/lib/auth';
import { currentIp } from '@/lib/client-ip';
import { mailEnabled } from '@/lib/mail';
import { LINK_HEADER } from '@/lib/one-time-link';
import { consumeForAddress, tooManyRequests } from '@/lib/rate-limit';
import { tooLarge, withLimitedBody } from '@/lib/read-body';

/**
 * The outside of Better Auth. Its plugins bring many more endpoints than Daelder uses (managing OAuth
 * clients, changing sessions and passkeys without a recent sign-in); only what is listed here is reachable.
 */
const PATHS = new Set([
  '/passkey/generate-register-options',
  '/passkey/verify-registration',
  '/passkey/generate-authenticate-options',
  '/passkey/verify-authentication',
  '/get-session',
  '/sign-out',
  '/token',
  '/jwks',
  '/error',
  '/oauth2/authorize',
  '/oauth2/consent',
  '/oauth2/continue',
  '/oauth2/token',
  '/oauth2/revoke',
  '/oauth2/introspect',
  '/oauth2/userinfo',
  '/oauth2/public-client',
  '/oauth2/public-client-prelogin',
  '/oauth2/end-session',
  '/oauth2/end-session/confirm',
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
]);
/** Only with mail: without it there is no code and no way back, so no password (mail.ts). */
const PASSWORD = new Set(['/sign-in/email', '/two-factor/send-otp', '/two-factor/verify-otp']);
const REGISTRATION = new Set(['/passkey/generate-register-options', '/passkey/verify-registration']);
const BASE = '/api/auth';

/** Far more than any sign-in or token request. */
export const MAX_AUTH_BODY_BYTES = 100 * 1024;

export async function handleAuthRequest(request: Request): Promise<Response> {
  const wait = consumeForAddress('auth');
  if (wait) return tooManyRequests(wait);
  const { pathname } = new URL(request.url);
  // Discovery documents live at the root of the site (RFC 8414, RFC 9728).
  if (!pathname.startsWith('/.well-known/')) {
    const path = pathname.startsWith(`${BASE}/`) ? pathname.slice(BASE.length) : '';
    if (!PATHS.has(path) && !(PASSWORD.has(path) && mailEnabled())) return Response.json({ message: 'Not found' }, { status: 404 });
    // guardConnecting in auth.ts sets max_age in the query, and Better Auth would read a POST from its body.
    // Apps open this address in a browser, which is a GET.
    if (path === '/oauth2/authorize' && request.method !== 'GET') return Response.json({ message: 'Method not allowed' }, { status: 405, headers: { allow: 'GET' } });
    if (PASSWORD.has(path)) {
      const password = consumeForAddress('password');
      if (password) return tooManyRequests(password);
    }
    if (REGISTRATION.has(path)) {
      const registration = consumeForAddress('registration');
      if (registration) return tooManyRequests(registration);
    }
  }
  const limited = await withLimitedBody(request, MAX_AUTH_BODY_BYTES);
  if (!limited) return tooLarge({ message: 'Request too large' });
  // Better Auth reads the address from this header: give it ours, never the visitor's.
  const headers = new Headers(limited.headers);
  const ip = currentIp();
  if (ip) headers.set('x-forwarded-for', ip);
  else headers.delete('x-forwarded-for');
  const url = new URL(limited.url);
  const token = headers.get(LINK_HEADER);
  if (token !== null) url.searchParams.set('context', token);
  return getAuth().handler(new Request(new Request(url, limited), { headers }));
}
