/**
 * A client that is still sending only sees the answer when we keep reading for a moment; closing at once
 * looks like a broken connection. Throws away at most `max` bytes in five seconds, then stops.
 */
async function discard(reader: ReadableStreamDefaultReader<Uint8Array>, max: number): Promise<void> {
  const timer = setTimeout(() => void reader.cancel().catch(() => undefined), 5000);
  try {
    for (let size = 0; size <= max; ) {
      const { done, value } = await reader.read();
      if (done) return;
      size += value.byteLength;
    }
    await reader.cancel();
  } catch {
    // The client is gone.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads a request body up to `max` bytes. Returns null as soon as it is clear that there is more: from
 * content-length before anything is read, otherwise while reading. The rest is never kept in memory.
 */
export async function readBody(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) {
    if (request.body) void discard(request.body.getReader(), max);
    return null;
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      void discard(reader, max);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** The same request with a body of at most `max` bytes, already read, or null when it is larger. */
export async function withLimitedBody(request: Request, max: number): Promise<Request | null> {
  if (request.method === 'GET' || request.method === 'HEAD') return request;
  const body = await readBody(request, max);
  if (!body) return null;
  return new Request(request.url, { method: request.method, headers: request.headers, body, signal: request.signal });
}

export function tooLarge(body: unknown): Response {
  return Response.json(body, { status: 413 });
}
