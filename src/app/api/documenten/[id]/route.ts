import { hasMcpConsent } from '@/lib/auth-memberships';
import { contentDisposition } from '@/lib/content-disposition';
import { verifyDocumentUrl } from '@/lib/signed-url';
import { newRequestId, ServiceError } from '@/services/context';
import { readDocument } from '@/services/documents';

export const dynamic = 'force-dynamic';

/** Download through a signed URL (get_document): five minutes valid, membership checked again. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const claims = verifyDocumentUrl(id, new URL(request.url).searchParams);
  if (!claims) return new Response('Link ongeldig of verlopen', { status: 403 });
  if (claims.clientId && !(await hasMcpConsent(claims.clientId, claims.userId, claims.administrationId))) return new Response('Link ongeldig of verlopen', { status: 403 });
  try {
    const { meta, bytes } = await readDocument({ userId: claims.userId, administrationId: claims.administrationId, source: 'mcp', clientId: claims.clientId, requestId: newRequestId() }, id);
    return new Response(Buffer.from(bytes), {
      headers: {
        'content-type': meta.mimeType,
        'content-disposition': contentDisposition('attachment', meta.originalFilename),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 403 });
    throw e;
  }
}
