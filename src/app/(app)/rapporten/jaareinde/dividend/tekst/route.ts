import type { NextRequest } from 'next/server';
import { getDividend } from '@/services/belgium/dividend';
import { ServiceError } from '@/services/context';
import { requireSessionCtx } from '@/lib/session';

/** The saved text of the report or the minutes, for a word processor. */
export async function GET(request: NextRequest): Promise<Response> {
  const ctx = await requireSessionCtx();
  const q = request.nextUrl.searchParams;
  const name = q.get('stuk') === 'verslag' ? 'verslag' : 'notulen';
  try {
    const item = (await getDividend(ctx, { year: Number(q.get('jaar')) })).items.find((i) => i.id === q.get('id'));
    const text = name === 'verslag' ? item?.report : item?.minutes;
    if (!text) return new Response('Niet gevonden', { status: 404 });
    // The mark tells Word that the text is UTF-8.
    return new Response(`\uFEFF${text.replace(/\r?\n/g, '\r\n')}`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="${name}-${item!.date}.txt"`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  } catch (e) {
    if (e instanceof ServiceError) return new Response('Niet gevonden', { status: 404 });
    throw e;
  }
}
