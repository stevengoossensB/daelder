import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { getEInvoice } from '@/services/belgium/e-invoice';
import { ServiceError } from '@/services/context';

export const dynamic = 'force-dynamic';

/** The e-invoice (UBL) of a final Belgian invoice, with the PDF inside. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const file = await getEInvoice(ctx, { id, withPdf: true });
    return new Response(file.xml, {
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'content-disposition': contentDisposition('attachment', file.filename),
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
