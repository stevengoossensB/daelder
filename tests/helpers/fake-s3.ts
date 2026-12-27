import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** A local stand-in for S3-compatible storage: put, get, list in pages of two, and delete one object. */
export async function startFakeS3(bucket: string) {
  const objects = new Map<string, Buffer>();
  let refuse: ((method: string, key: string) => boolean) | undefined;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const key = decodeURIComponent(url.pathname).slice(bucket.length + 2);
    const xml = (status: number, body: string) => res.writeHead(status, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
    if (refuse?.(req.method!, key)) return xml(403, '<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>');
    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const all = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get('prefix') ?? '')).sort();
      const from = Number(url.searchParams.get('continuation-token') ?? 0);
      const page = all.slice(from, from + 2);
      const more = from + 2 < all.length;
      return xml(200, `<ListBucketResult><Name>${bucket}</Name><KeyCount>${page.length}</KeyCount><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ''}${page.map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k)!.length}</Size></Contents>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'PUT') {
      objects.set(key, Buffer.concat(chunks));
      return res.writeHead(200).end();
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return res.writeHead(204).end();
    }
    const found = objects.get(key);
    return found ? res.writeHead(200).end(found) : xml(404, '<Error><Code>NoSuchKey</Code></Error>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    objects,
    /** Requests this says yes to are answered with "access denied". */
    refuses(when: typeof refuse) {
      refuse = when;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
