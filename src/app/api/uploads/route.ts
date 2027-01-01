import { BusyError, inRequestTurn } from '@/db/turns';
import { hasMcpConsent } from '@/lib/auth-memberships';
import { consumeForAddress, tooManyRequests } from '@/lib/rate-limit';
import { readBody, tooLarge } from '@/lib/read-body';
import { type UploadClaims, verifyUploadUrl } from '@/lib/upload-url';
import { type Ctx, newRequestId, ServiceError } from '@/services/context';
import { attachEntryDocument } from '@/services/entry-documents';
import { uploadPurchaseDocument } from '@/services/purchases';
import { MAX_UPLOAD_BYTES } from '@/services/upload-limit';

export const dynamic = 'force-dynamic';

/**
 * Upload through a one-time URL from request_document_upload: signed, 15 minutes valid, membership
 * checked again. The nonce is the idempotency key, so the URL accepts one file. It becomes a receipt, or goes with
 * the manual entry or bank transaction the URL was made for.
 */
export async function POST(request: Request): Promise<Response> {
  const wait = consumeForAddress('uploadAddress');
  if (wait) return tooManyRequests(wait);
  const params = new URL(request.url).searchParams;
  const claims = verifyUploadUrl(params);
  if (!claims) return Response.json({ error: 'Link ongeldig of verlopen' }, { status: 403 });
  // Disconnecting a client also ends the links it still has.
  if (claims.clientId && !(await hasMcpConsent(claims.clientId, claims.userId, claims.administrationId))) return Response.json({ error: 'Link ongeldig of verlopen' }, { status: 403 });
  try {
    return await inRequestTurn(claims.userId, { length: request.headers.get('content-length'), chunked: !request.headers.has('content-length') }, () => store(request, params, claims));
  } catch (e) {
    if (e instanceof BusyError) return tooManyRequests(5, { error: e.message });
    throw e;
  }
}

async function store(request: Request, params: URLSearchParams, claims: UploadClaims): Promise<Response> {
  const bytes = await readBody(request, MAX_UPLOAD_BYTES);
  if (!bytes) return tooLarge({ error: 'Het bestand is groter dan 20 MB.' });
  const filename = (params.get('filename') ?? 'upload').slice(0, 255) || 'upload';
  try {
    const ctx: Ctx = { userId: claims.userId, administrationId: claims.administrationId, source: 'mcp', clientId: claims.clientId || undefined, requestId: newRequestId() };
    const file = { filename, bytes, idempotencyKey: `upload-url:${claims.nonce}` };
    if (claims.target) {
      const attached = await attachEntryDocument(ctx, { ...file, target: claims.target });
      return Response.json(attached, { status: attached.alreadyAttached ? 200 : 201 });
    }
    const doc = await uploadPurchaseDocument(ctx, file);
    return Response.json(doc, { status: doc.duplicate ? 200 : 201 });
  } catch (e) {
    if (e instanceof ServiceError) {
      const status = e.code === 'validation' ? 400 : e.code === 'conflict' ? 409 : e.code === 'not_found' ? 404 : e.code === 'rate_limited' ? 429 : 403;
      return Response.json({ error: e.message }, { status });
    }
    throw e;
  }
}
