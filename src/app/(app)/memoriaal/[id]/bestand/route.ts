import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { readDocument } from '@/services/documents';
import { getManualEntry } from '@/services/manual-entries';

export const dynamic = 'force-dynamic';

/** The document a memoriaal is based on, for the signed-in user. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const { documentId } = await getManualEntry(ctx, id);
    if (!documentId) return new Response('Geen bestand', { status: 404 });
    const { meta, bytes } = await readDocument(ctx, documentId);
    return new Response(Buffer.from(bytes), {
      headers: {
        'content-type': meta.mimeType,
        'content-disposition': contentDisposition('inline', meta.originalFilename),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
