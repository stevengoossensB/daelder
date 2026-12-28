import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

/**
 * A local stand-in for signing in with ChatGPT and for reading with a plan: the browser page, tokens that work once, the
 * models and a stream. Invented accounts and tokens.
 */
export async function startFakeChatGpt(port = 0) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const requests: { path: string; form: Record<string, string>; authorization: string | undefined; body: Record<string, unknown> | null }[] = [];
  const codes = new Map<string, { nonce: string; clientId: string }>();
  const live = { refresh: new Set<string>(), access: new Set<string>() };
  const options = {
    subject: 'user-A',
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    expiresIn: 3600,
    audience: null as string | null,
    nonce: null as string | null,
    refreshError: null as { status: number; code: string } | null,
    refreshDelayMs: 0,
    revokeStatus: 200,
    models: [{ slug: 'gpt-6.1-terra', display_name: 'Terra', visibility: 'list' }, { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' }, { slug: 'gpt-6.2-sol', display_name: 'Sol', visibility: 'list' }],
    /** The events of /v1/responses, or an HTTP error. */
    answer: { events: [] as object[] } as { events: object[] } | { status: number; code: string },
  };
  let url = '';
  const tokens = async (nonce: string | null, clientId: string) => {
    const access = `access-${randomUUID()}`;
    const refresh = `refresh-${randomUUID()}`;
    live.access.add(access);
    live.refresh.add(refresh);
    const idToken = await new SignJWT({ email: 'owner@example.test', ...(nonce ? { nonce: options.nonce ?? nonce } : {}) }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(url).setAudience(options.audience ?? clientId).setSubject(options.subject).setIssuedAt().setExpirationTime('1h').sign(privateKey);
    return { access_token: access, refresh_token: refresh, id_token: idToken, token_type: 'Bearer', expires_in: options.expiresIn, scope: options.scope };
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const at = new URL(req.url ?? '/', url);
    const isJson = req.headers['content-type']?.includes('json');
    const form = isJson ? {} : Object.fromEntries(new URLSearchParams(text));
    requests.push({ path: at.pathname, form, authorization: req.headers.authorization, body: isJson && text ? (JSON.parse(text) as Record<string, unknown>) : null });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const authorized = live.access.has((req.headers.authorization ?? '').replace('Bearer ', ''));
    if (at.pathname === '/api/accounts/authorize') {
      // The page of OpenAI, where the user agrees at once.
      res.writeHead(302, { location: approve(at.toString()) });
      return res.end();
    }
    if (at.pathname === '/.well-known/jwks.json') return json(200, { keys: [jwk] });
    if (at.pathname === '/.well-known/openid-configuration') return json(200, { issuer: url, revocation_endpoint: `${url}/revoke` });
    if (at.pathname === '/revoke') {
      live.refresh.delete(form.token!);
      return json(options.revokeStatus, {});
    }
    if (at.pathname === '/api/accounts/oauth/token') {
      if (form.grant_type === 'authorization_code') {
        const known = codes.get(form.code!);
        codes.delete(form.code!);
        if (!known || known.clientId !== form.client_id) return json(400, { error: 'invalid_grant' });
        return json(200, await tokens(known.nonce, known.clientId));
      }
      await new Promise((r) => setTimeout(r, options.refreshDelayMs));
      if (options.refreshError) return json(options.refreshError.status, { error: options.refreshError.code });
      if (!live.refresh.delete(form.refresh_token!)) return json(400, { error: { code: 'refresh_token_reused' } });
      return json(200, await tokens(null, form.client_id!));
    }
    if (!authorized) return json(401, { error: { code: 'subscription_sharing_invalid_user', message: `about ${req.headers.authorization}` } });
    if (at.pathname === '/v1/models') return json(200, { models: options.models });
    if ('status' in options.answer) return json(options.answer.status, { error: { code: options.answer.code, message: `about ${req.headers.authorization}` } });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of options.answer.events) res.write(`event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** The user agrees: the address the browser is sent back to. */
  function approve(authorizeUrl: string): string {
    const q = new URL(authorizeUrl).searchParams;
    const isNew = q.get('client_id') === 'dynamic_agent_client';
    const clientId = isNew ? `oaiapp_${randomUUID()}` : q.get('client_id')!;
    const code = randomUUID();
    codes.set(code, { nonce: q.get('nonce')!, clientId });
    return `${q.get('redirect_uri')}?${new URLSearchParams({ code, state: q.get('state')!, scope: options.scope, ...(isNew ? { client_id: clientId } : {}) })}`;
  }

  return {
    url,
    requests,
    options,
    live,
    approve,
    /** Access tokens stop working, as when they expire early. */
    dropAccess: () => live.access.clear(),
    /** The user disconnects Daelder in ChatGPT. */
    disconnect: () => {
      live.access.clear();
      live.refresh.clear();
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The stream of a complete answer with `text`. */
export const streamed = (text: string, end = 'response.completed') => ({
  events: [
    { type: 'response.created', response: { id: 'r' } },
    { type: 'response.output_text.delta', delta: text.slice(0, 40) },
    { type: 'response.output_text.delta', delta: text.slice(40) },
    // The last event has no text itself.
    { type: end, response: { id: 'r', model: 'gpt-6.1-terra-dated', output: [], usage: { input_tokens: 5, output_tokens: 6 } } },
  ],
});
