import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { readDocument } from '@/services/documents';
import { getPurchaseDocument } from '@/services/purchases';

export const dynamic = 'force-dynamic';

/** The uploaded file for the signed-in user, inline for the preview (the JPEG of a HEIC photo when there is one). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const doc = await getPurchaseDocument(ctx, id);
    const documentId = doc.previewDocumentId ?? doc.documentId;
    if (!documentId) return new Response('Geen bestand', { status: 404 });
    const { meta, bytes } = await readDocument(ctx, documentId);
    return new Response(Buffer.from(bytes), {
      headers: {
        'content-type': meta.mimeType,
        // A browser runs scripts in XML, so an e-invoice is only ever a download.
        'content-disposition': contentDisposition(meta.mimeType === 'application/xml' ? 'attachment' : 'inline', meta.originalFilename),
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
