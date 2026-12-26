import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '@/env';

/** Short-lived signed download URLs for documents (PLAN.md 8: five minutes). */

export const DOWNLOAD_URL_TTL_SECONDS = 300;

interface Claims {
  administrationId: string;
  userId: string;
  documentId: string;
  /** The MCP client that asked for the link; it stops working when the user disconnects that client. */
  clientId?: string;
  expiresAt: number;
}

function signature(c: Claims): string {
  const key = createHmac('sha256', env().BETTER_AUTH_SECRET).update('frugalbird.document-url.v1').digest();
  return createHmac('sha256', key).update([c.administrationId, c.userId, c.documentId, c.expiresAt, ...(c.clientId ? [c.clientId] : [])].join('\n')).digest('base64url');
}

export function signDocumentUrl(c: Omit<Claims, 'expiresAt'>, now = Date.now()): { url: string; expiresAt: string } {
  const claims = { ...c, expiresAt: Math.floor(now / 1000) + DOWNLOAD_URL_TTL_SECONDS };
  const u = new URL(`/api/documenten/${c.documentId}`, env().APP_URL);
  u.searchParams.set('a', claims.administrationId);
  u.searchParams.set('u', claims.userId);
  if (claims.clientId) u.searchParams.set('c', claims.clientId);
  u.searchParams.set('e', String(claims.expiresAt));
  u.searchParams.set('s', signature(claims));
  return { url: u.toString(), expiresAt: new Date(claims.expiresAt * 1000).toISOString() };
}

/** The claims of a valid, unexpired URL for this document, or null. */
export function verifyDocumentUrl(documentId: string, params: URLSearchParams, now = Date.now()): Claims | null {
  const claims = { administrationId: params.get('a') ?? '', userId: params.get('u') ?? '', documentId, clientId: params.get('c') || undefined, expiresAt: Number(params.get('e')) };
  const given = Buffer.from(params.get('s') ?? '');
  const expected = Buffer.from(signature(claims));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (!Number.isSafeInteger(claims.expiresAt) || claims.expiresAt < Math.floor(now / 1000)) return null;
  return claims;
}
