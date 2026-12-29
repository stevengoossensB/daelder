import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { getPeppolOriginal } from '@/services/belgium/peppol-receive';
import { ServiceError } from '@/services/context';

export const dynamic = 'force-dynamic';

/** The file as it came in through Peppol. Always to save: a browser would open the xml as a page of this site. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const { meta, bytes } = await getPeppolOriginal(ctx, id);
    return new Response(Buffer.from(bytes), {
      headers: { 'content-type': meta.mimeType, 'content-disposition': contentDisposition('attachment', meta.originalFilename), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
