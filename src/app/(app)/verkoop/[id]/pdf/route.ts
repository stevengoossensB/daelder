import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getSalesInvoicePdf } from '@/services/sales-invoices';

export const dynamic = 'force-dynamic';

/** The invoice PDF for the signed-in user: stored once when final, a preview when draft. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const pdf = await getSalesInvoicePdf(ctx, id);
    const download = new URL(request.url).searchParams.has('download');
    return new Response(Buffer.from(pdf.bytes), {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': contentDisposition(download ? 'attachment' : 'inline', pdf.filename),
        'cache-control': 'private, no-store',
      },
    });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
