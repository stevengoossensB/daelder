import { contentDisposition } from '@/lib/content-disposition';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { downloadPaymentFile } from '@/services/payment-files';

export const dynamic = 'force-dynamic';

/** The SEPA file for the bank. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  try {
    const { filename, xml } = await downloadPaymentFile(ctx, { id });
    return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8', 'content-disposition': contentDisposition('attachment', filename), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  } catch (e) {
    if (e instanceof ServiceError) return new Response(e.message, { status: e.code === 'not_found' ? 404 : 400 });
    throw e;
  }
}
