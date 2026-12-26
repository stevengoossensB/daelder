/**
 * The security headers of every answer (PLAN.md fase 8). Set by the http guard, before Next.js sees the
 * request. Next.js reads the nonce from the policy on the request and puts it on its own scripts.
 *
 * Documents in S3 need no exception: the browser gets them from the app. Nor does the way back to an MCP
 * client after consent: that is a navigation by script, which form-action does not cover.
 */

/** Uploaded files and invoices as pdf: shown in a frame on our own pages, and in nobody else's. */
const FILE = /^\/(inkoop|verkoop)\/[^/]+\/(bestand|pdf)\/?$/;
const DATA = /^\/(api|mcp|\.well-known)(\/|$)/;

export function contentSecurityPolicy(pathname: string, nonce: string, dev: boolean): string {
  if (FILE.test(pathname)) return "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
  if (DATA.test(pathname)) return "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  return [
    "default-src 'self'",
    // React needs eval in development only.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    // Components set sizes and positions in style attributes, which a nonce cannot cover.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? ' ws: wss:' : ''}`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function securityHeaders(opts: { pathname: string; nonce: string; appUrl: string; dev: boolean }): Record<string, string> {
  return {
    'content-security-policy': contentSecurityPolicy(opts.pathname, opts.nonce, opts.dev),
    'x-frame-options': FILE.test(opts.pathname) ? 'SAMEORIGIN' : 'DENY',
    'x-content-type-options': 'nosniff',
    // Registration links and signed download links have their secret in the address.
    'referrer-policy': 'no-referrer',
    // Only for this address: other names on the domain are not ours to decide about.
    ...(opts.appUrl.startsWith('https://') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  };
}
