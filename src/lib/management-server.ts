import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { type Management, ManagementError, type ManagementErrorCode } from '@/services/management';

/**
 * The management link over HTTP (docs/beheerkoppeling.md), for another program on the same server. Not for the
 * internet: there is no limit on attempts, only a key that cannot be guessed. Every request leaves one line in
 * the log, without the key, the link or anything about a person.
 */

const MIN_KEY_BYTES = 32;
const MAX_BODY_BYTES = 10_000;

/** Without a good key the process does not start. */
export function assertManagementKey(key: string | undefined): string {
  if (!key || Buffer.byteLength(key) < MIN_KEY_BYTES) throw new Error(`MANAGEMENT_KEY must be at least ${MIN_KEY_BYTES} bytes. Make one with: openssl rand -hex 32`);
  return key;
}

type RequestErrorCode = 'unauthorized' | 'unknown_command' | 'invalid_json' | 'too_large' | 'internal_error';

const STATUS: Record<ManagementErrorCode | RequestErrorCode, number> = {
  invalid_input: 400,
  invalid_json: 400,
  unauthorized: 401,
  not_found: 404,
  unknown_command: 404,
  key_reused: 409,
  read_only: 409,
  not_read_only: 409,
  too_early: 409,
  storage_mismatch: 409,
  deleted: 410,
  too_large: 413,
  internal_error: 500,
  files_left: 500,
};

class RequestError extends Error {
  constructor(readonly code: RequestErrorCode) {
    super(code);
  }
}

const digest = (text: string) => createHash('sha256').update(text).digest();

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new RequestError('too_large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new RequestError('invalid_json');
  }
}

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Command {
  name: 'create' | 'read_only' | 'delete' | 'status';
  administrationId: string | null;
  run(): Promise<object>;
}

function commandOf(req: http.IncomingMessage, management: Management): Command | null {
  const parts = (req.url ?? '').split('/');
  const [root, version, collection, id, part] = parts;
  if (root !== '' || version !== 'v1' || collection !== 'administrations' || parts.length > 5) return null;
  const key = req.headers['idempotency-key'];
  if (id === undefined) return req.method === 'POST' ? { name: 'create', administrationId: null, run: async () => management.create(key, await readJson(req)) } : null;
  // Checked here, because it goes into the log.
  if (!ID.test(id)) return null;
  const administrationId = id.toLowerCase();
  if (part === 'read-only') return req.method === 'PUT' ? { name: 'read_only', administrationId, run: async () => management.setReadOnly(key, administrationId, await readJson(req)) } : null;
  if (part !== undefined) return null;
  if (req.method === 'DELETE') return { name: 'delete', administrationId, run: () => management.delete(key, administrationId) };
  if (req.method === 'GET') return { name: 'status', administrationId, run: () => management.status(administrationId) };
  return null;
}

/** What may be in the log about an unexpected error. Never its message: that can hold what was sent. */
function describe(e: unknown): Record<string, unknown> {
  const cause = e instanceof Error && e.cause ? e.cause : e;
  const { name, code, constraint } = (cause ?? {}) as { name?: unknown; code?: unknown; constraint?: unknown };
  return Object.fromEntries(Object.entries({ error: name, errorCode: code, constraint }).filter(([, v]) => typeof v === 'string' && /^[\w.-]{1,100}$/.test(v)));
}

export function createManagementServer(opts: { key: string; management: Management; log?: (line: string) => void }): http.Server {
  const expected = digest(`Bearer ${assertManagementKey(opts.key)}`);
  const log = opts.log ?? console.log;

  const server = http.createServer((req, res) => {
    void (async () => {
      const started = Date.now();
      let command: Command | null = null;
      let status = 200;
      let body: object;
      let extra: Record<string, unknown> = {};
      try {
        // Before anything else, so that nobody without the key learns which commands there are.
        if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) throw new RequestError('unauthorized');
        command = commandOf(req, opts.management);
        if (!command) throw new RequestError('unknown_command');
        body = await command.run();
        if (command.name === 'create') command = { ...command, administrationId: (body as { administrationId: string }).administrationId };
      } catch (e) {
        const known = e instanceof ManagementError || e instanceof RequestError;
        const code = known ? e.code : 'internal_error';
        if (!known || code === 'files_left') extra = describe(e);
        status = STATUS[code];
        body = { error: code, ...(e instanceof ManagementError && e.possibleAt ? { possibleAt: e.possibleAt } : {}) };
      }
      log(JSON.stringify({ at: new Date().toISOString(), command: command?.name ?? null, administrationId: command?.administrationId ?? null, status, result: 'error' in body ? body.error : 'ok', ms: Date.now() - started, ...extra }));
      // The start link is in the answer to one command: nothing in between may keep it.
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}), ...(status === 401 || status === 413 ? { Connection: 'close' } : {}) });
      res.end(JSON.stringify(body));
    })().catch(() => res.destroy());
  });
  server.requestTimeout = 30_000;
  return server;
}
