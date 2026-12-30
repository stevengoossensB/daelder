/**
 * Links that work once: to register, for an invitation and to get back in. Whoever has the code can use it, and the
 * address of a request ends up in the access log of a proxy. So the code stands behind a `#`, which a browser never
 * sends, and goes to the server in a body or a header (B228).
 */

/** In place of `context` in the address, where the passkey plugin of Better Auth puts it. */
export const LINK_HEADER = 'x-daelder-link';

export function oneTimeLink(appUrl: string, path: '/registreren' | '/uitnodiging' | '/herstellen', token: string): string {
  const url = new URL(path, appUrl);
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

/** The code in an address, or ''. Links made by version 0.6.2 and before have it behind a `?`. */
export function tokenInLink(url: string): string {
  const { hash, searchParams } = new URL(url);
  return new URLSearchParams(hash.slice(1)).get('token') ?? searchParams.get('token') ?? '';
}
