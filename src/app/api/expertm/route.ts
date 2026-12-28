import { requireActionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { uploadExpertmFile } from '@/services/belgium/expertm-import';

export const dynamic = 'force-dynamic';

const STATUS: Record<ServiceError['code'], number> = { validation: 400, conflict: 409, not_found: 404, rate_limited: 429, forbidden: 403 };

/**
 * Takes the backup of an Expert/M dossier from the screen (docs/expertm.md). A route and not a server action, because a
 * backup is far larger than a form may be: it goes to the disk as it arrives. The session and the header with the
 * administration that the page shows are checked as in a server action; another site cannot send that header.
 */
export async function POST(request: Request): Promise<Response> {
  const ctx = await requireActionCtx();
  const body = request.body;
  if (!body) return Response.json({ error: 'Het bestand is leeg.' }, { status: 400 });
  try {
    return Response.json(await uploadExpertmFile(ctx, { filename: new URL(request.url).searchParams.get('filename') ?? '', chunks: chunksOf(body) }));
  } catch (e) {
    if (e instanceof ServiceError) return Response.json({ error: e.message }, { status: STATUS[e.code] });
    throw e;
  }
}

async function* chunksOf(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    // Also when the rest is not wanted: the browser then stops sending.
    await reader.cancel().catch(() => undefined);
  }
}
