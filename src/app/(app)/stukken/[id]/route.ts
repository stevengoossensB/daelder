import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { readDocument } from '@/services/documents';

export const dynamic = 'force-dynamic';

/** What a browser shows by itself. The rest is a file to save: an xml would open as a page of this site. */
const SHOWN = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/** A document with a manual entry or bank transaction, for the signed-in user. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const { meta, bytes } = await readDocument(ctx, id);
    return new Response(Buffer.from(bytes), {
      headers: {
        'content-type': meta.mimeType,
        'content-disposition': contentDisposition(SHOWN.includes(meta.mimeType) ? 'inline' : 'attachment', meta.originalFilename),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
