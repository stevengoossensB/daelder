import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { env } from '@/env';
import { type EntryDocumentTarget } from '@/services/entry-documents';

/**
 * One-time upload URLs for MCP clients (PLAN.md 8: request_document_upload). The URL carries the
 * administration, user and a nonce, signed with HMAC; the nonce becomes the idempotency key of the
 * upload, so a second upload with other bytes is refused. A URL can be made for one manual entry or bank transaction;
 * that is signed too, so it cannot attach a file to another one.
 */

export const UPLOAD_URL_TTL_SECONDS = 900;

export interface UploadClaims {
  administrationId: string;
  userId: string;
  clientId: string;
  nonce: string;
  expiresAt: number;
  target?: EntryDocumentTarget;
}

/** The target as a query parameter: its name and value, both in the signature. */
function targetParam(t: EntryDocumentTarget): [string, string] {
  return 'manualEntryId' in t ? ['m', t.manualEntryId] : ['b', t.bankTransactionId];
}

function readTarget(params: URLSearchParams): EntryDocumentTarget | undefined {
  const manualEntryId = params.get('m');
  if (manualEntryId !== null) return { manualEntryId };
  const bankTransactionId = params.get('b');
  return bankTransactionId === null ? undefined : { bankTransactionId };
}

function signature(c: UploadClaims): string {
  const key = createHmac('sha256', env().BETTER_AUTH_SECRET).update('frugalbird.upload-url.v1').digest();
  return createHmac('sha256', key).update([c.administrationId, c.userId, c.clientId, c.nonce, c.expiresAt, ...(c.target ? targetParam(c.target) : [])].join('\n')).digest('base64url');
}

export function signUploadUrl(c: { administrationId: string; userId: string; clientId?: string; target?: EntryDocumentTarget }, now = Date.now()): { url: string; expiresAt: string; nonce: string } {
  const claims: UploadClaims = { administrationId: c.administrationId, userId: c.userId, clientId: c.clientId ?? '', nonce: randomUUID(), expiresAt: Math.floor(now / 1000) + UPLOAD_URL_TTL_SECONDS, target: c.target };
  const u = new URL('/api/uploads', env().APP_URL);
  u.searchParams.set('a', claims.administrationId);
  u.searchParams.set('u', claims.userId);
  u.searchParams.set('c', claims.clientId);
  u.searchParams.set('n', claims.nonce);
  u.searchParams.set('e', String(claims.expiresAt));
  if (claims.target) u.searchParams.set(...targetParam(claims.target));
  u.searchParams.set('s', signature(claims));
  return { url: u.toString(), expiresAt: new Date(claims.expiresAt * 1000).toISOString(), nonce: claims.nonce };
}

/** The claims of a valid, unexpired upload URL, or null. */
export function verifyUploadUrl(params: URLSearchParams, now = Date.now()): UploadClaims | null {
  const claims: UploadClaims = {
    administrationId: params.get('a') ?? '',
    userId: params.get('u') ?? '',
    clientId: params.get('c') ?? '',
    nonce: params.get('n') ?? '',
    expiresAt: Number(params.get('e')),
    target: readTarget(params),
  };
  const given = Buffer.from(params.get('s') ?? '');
  const expected = Buffer.from(signature(claims));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (!Number.isSafeInteger(claims.expiresAt) || claims.expiresAt < Math.floor(now / 1000)) return null;
  if (!/^[0-9a-f-]{36}$/.test(claims.nonce)) return null;
  return claims;
}
