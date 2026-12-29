import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** A local stand-in for signing in with Microsoft and for the mail part of Graph. Invented accounts, tokens and folders. */
export async function startFakeMicrosoft(port = 0) {
  const codes = new Map<string, { challenge: string; redirectUri: string; scope: string }>();
  const live = { refresh: new Set<string>(), access: new Set<string>() };
  const requests: { path: string; form: Record<string, string>; body: Record<string, unknown> | null }[] = [];
  const options = {
    email: 'Eva@Example.test' as string | null,
    expiresIn: 3600,
    /** Instead of what was asked for. */
    scope: null as string | null,
    tokenError: null as { status: number; error: string } | null,
    rotate: true,
    /** Instead of 202 for a mail; `drop` breaks the connection after the mail was received. */
    send: null as { status: number; code: string } | 'drop' | null,
    shared: ['facturen@example.test'],
    /** Instead of doing what was asked for with a mail: this status, for a path that matches. */
    fail: null as { path: RegExp; status: number } | null,
  };
  /** The mails in the mailbox, whole. */
  const box: { id: string; folder: string; raw: string }[] = [];
  let url = '';
  const tokens = (scope: string, refresh = `refresh-${randomUUID()}`) => {
    const access = `access-${randomUUID()}`;
    live.access.add(access);
    live.refresh.add(refresh);
    return { token_type: 'Bearer', access_token: access, ...(options.rotate || !live.refresh.has(refresh) ? { refresh_token: refresh } : {}), expires_in: options.expiresIn, scope: options.scope ?? scope };
  };
  const folder = (id: string, displayName: string, childFolderCount = 0) => ({ id, displayName, childFolderCount });
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const at = new URL(req.url ?? '/', url);
    const isJson = req.headers['content-type']?.includes('json');
    const form = isJson ? {} : Object.fromEntries(new URLSearchParams(text));
    requests.push({ path: at.pathname, form, body: isJson && text ? (JSON.parse(text) as Record<string, unknown>) : null });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (at.pathname.endsWith('/oauth2/v2.0/authorize')) {
      // The page of Microsoft, where the user agrees at once.
      res.writeHead(302, { location: approve(at.toString()) });
      return res.end();
    }
    if (at.pathname.endsWith('/oauth2/v2.0/token')) {
      if (options.tokenError) return json(options.tokenError.status, { error: options.tokenError.error, error_description: `about ${form.client_secret}` });
      if (form.client_secret !== FAKE_SECRET) return json(401, { error: 'invalid_client' });
      if (form.grant_type === 'authorization_code') {
        const known = codes.get(form.code!);
        codes.delete(form.code!);
        if (!known || known.redirectUri !== form.redirect_uri || createHash('sha256').update(form.code_verifier!).digest('base64url') !== known.challenge) return json(400, { error: 'invalid_grant' });
        return json(200, tokens(known.scope));
      }
      if (!live.refresh.has(form.refresh_token!)) return json(400, { error: 'invalid_grant' });
      if (options.rotate) live.refresh.delete(form.refresh_token!);
      return json(200, tokens('', options.rotate ? undefined : form.refresh_token));
    }
    if (!live.access.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
    if (at.pathname === '/v1.0/me') return json(200, { mail: options.email, userPrincipalName: 'geen adres' });
    if (at.pathname === '/v1.0/me/sendMail') {
      if (options.send === 'drop') return req.socket.destroy();
      if (options.send) return json(options.send.status, { error: { code: options.send.code, message: 'about somebody@example.test' } });
      res.writeHead(202);
      return res.end();
    }
    const folders = /^\/v1\.0\/(?:me|users\/([^/]+))\/mailFolders(?:\/([^/]+)\/childFolders)?$/.exec(at.pathname);
    if (folders) {
      const [, mailbox, parent] = folders;
      if (mailbox && !options.shared.includes(decodeURIComponent(mailbox))) return json(403, { error: { code: 'ErrorAccessDenied' } });
      if (parent) return json(200, { value: [folder('inbox/facturen=', 'Facturen')] });
      if (at.searchParams.has('$skip')) return json(200, { value: [folder('verwerkt', 'Verwerkt')] });
      return json(200, { value: [folder('inbox', mailbox ? 'Gedeeld' : 'Postvak IN', 1)], '@odata.nextLink': `${url}${at.pathname}?$skip=1` });
    }
    const about = /^\/v1\.0\/(?:me|users\/([^/]+))\/(?:mailFolders\/([^/]+)\/messages|messages\/([^/]+)\/(\$value|move))$/.exec(at.pathname);
    if (about) {
      const [, mailbox, folderId, messageId, what] = about;
      if (mailbox && !options.shared.includes(decodeURIComponent(mailbox))) return json(403, { error: { code: 'ErrorAccessDenied' } });
      if (req.headers.prefer !== 'IdType="ImmutableId"') return json(400, { error: { code: 'TheIdWouldChange' } });
      if (options.fail?.path.test(at.pathname)) return json(options.fail.status, { error: { code: 'Failure' } });
      if (folderId) {
        const skip = Number(at.searchParams.get('$skip') ?? 0);
        const all = box.filter((m) => m.folder === decodeURIComponent(folderId));
        return json(200, { value: all.slice(skip, skip + 2).map((m) => ({ id: m.id })), ...(all.length > skip + 2 ? { '@odata.nextLink': `${url}${at.pathname}?$skip=${skip + 2}` } : {}) });
      }
      const m = box.find((x) => x.id === decodeURIComponent(messageId!));
      if (!m) return json(404, { error: { code: 'ErrorItemNotFound' } });
      if (what === 'move') {
        m.folder = (JSON.parse(text) as { destinationId: string }).destinationId;
        return json(201, { id: m.id });
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(m.raw);
    }
    return json(404, { error: { code: 'ResourceNotFound' } });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** The user agrees: the address the browser is sent back to. */
  function approve(authorizeUrl: string): string {
    const q = new URL(authorizeUrl).searchParams;
    const code = randomUUID();
    codes.set(code, { challenge: q.get('code_challenge')!, redirectUri: q.get('redirect_uri')!, scope: q.get('scope')! });
    return `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state')! })}`;
  }

  return {
    url, requests, options, live, approve, box,
    /** The messages of the mails that were offered. */
    mails: () => requests.filter((r) => r.path === '/v1.0/me/sendMail').map((r) => r.body!.message as Record<string, unknown>),
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
export const FAKE_SECRET = 'invented-client-secret';
