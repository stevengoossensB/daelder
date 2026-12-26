import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { authPool, closePools } from '../../src/db/pools';
import { SESSION_TTL_SECONDS } from '../../src/lib/auth';
import { setRateLimitsForTests, LIMITS } from '../../src/lib/rate-limit';
import { createRegistrationToken } from '../../src/lib/registration-tokens';
import { type AccessSession, getMyAccess, removePasskey, replaceSession, revokeClient, revokeOtherSessions, revokeSession } from '../../src/services/access';
import { uploadPurchaseDocument, extractPurchaseDocument } from '../../src/services/purchases';
import { SoftBrowser, type SoftPasskey, createSoftPasskey } from '../helpers/authenticator';
import { asOwner, createTenant } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { startGuardedServer } from '../helpers/guarded-server';
import { signAccessToken } from '../helpers/tokens';

let server: Awaited<ReturnType<typeof startGuardedServer>>;
let app: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  app = await startAppServer();
  server = await startGuardedServer();
});
afterEach(() => setRateLimitsForTests(undefined));
afterAll(async () => {
  await server.close();
  await app.close();
  await closePools();
});

const browser = () => new SoftBrowser(process.env.APP_URL ?? '', server.url);
const link = (userId: string) => createRegistrationToken(authPool(), userId);

async function signedIn(name: string): Promise<{ userId: string; administrationId: string; web: SoftBrowser; passkey: SoftPasskey; session: () => Promise<AccessSession> }> {
  const { userId, administrationId } = await createTenant(name);
  const web = browser();
  const passkey = createSoftPasskey();
  expect((await web.register(passkey, await link(userId))).status).toBe(200);
  expect((await web.signIn(passkey)).status).toBe(200);
  return {
    userId, administrationId, web, passkey,
    session: async () => {
      const s = (await web.session())!.session;
      return { id: s.id, userId: s.userId, createdAt: new Date(s.createdAt) };
    },
  };
}
const age = (userId: string, minutes: number) => asOwner(`update auth.sessions set created_at = now() - make_interval(mins => $2) where user_id = $1`, [userId, minutes]);

describe('registering a passkey', () => {
  it('needs a link or a recent sign-in', async () => {
    const a = await signedIn('Recent');
    expect((await browser().register(createSoftPasskey())).status).toBe(401);
    expect((await browser().register(createSoftPasskey(), 'x'.repeat(43))).status).toBe(400);
    expect((await a.web.register(createSoftPasskey())).status).toBe(200);
    await age(a.userId, 11);
    const late = await a.web.register(createSoftPasskey());
    expect(late.status).toBe(403);
    expect(await late.json()).toMatchObject({ code: 'RECENT_SIGN_IN_REQUIRED' });
    expect((await getMyAccess(await a.session())).passkeys).toHaveLength(2);
  });

  it('with the link of somebody else does nothing while signed in, and keeps the link', async () => {
    const a = await signedIn('Ingelogd');
    const b = await createTenant('Uitgenodigd');
    const token = await link(b.userId);
    expect((await a.web.register(createSoftPasskey(), token)).status).toBe(409);
    expect((await getMyAccess(await a.session())).passkeys).toHaveLength(1);
    expect((await browser().register(createSoftPasskey(), token)).status).toBe(200);
  });

  it('works once per link, also when two registrations started with it', async () => {
    const { userId } = await createTenant('Tweemaal');
    const token = await link(userId);
    const results = await Promise.all([browser().register(createSoftPasskey(), token), browser().register(createSoftPasskey(), token), browser().register(createSoftPasskey(), token)]);
    expect(results.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
    expect((await asOwner('select 1 from auth.passkeys where user_id = $1', [userId])).rowCount).toBe(1);
  });
});

describe('endpoints of Better Auth that Daelder does not use', () => {
  it('do not exist, also not for a signed-in user', async () => {
    const a = await signedIn('Eindpunten');
    for (const path of ['/oauth2/create-client', '/oauth2/update-client', '/oauth2/delete-client', '/oauth2/client/rotate-secret', '/admin/oauth2/create-client', '/admin/oauth2/resources', '/oauth2/register', '/passkey/delete-passkey', '/passkey/update-passkey', '/update-session', '/update-user', '/list-sessions', '/revoke-sessions', '/sign-up/email', '/sign-in/email', '/change-email', '/delete-user', '//oauth2/create-client', '/oauth2/create-client/', '/%6Fauth2/create-client', '/x/../oauth2/create-client']) {
      expect((await a.web.post(`/api/auth${path}`, {})).status, path).toBe(404);
    }
    expect((await a.web.fetch('/api/auth/jwks')).status).toBe(200);
    expect((await a.web.fetch('/.well-known/oauth-protected-resource/mcp')).status).toBe(200);
    expect((await a.web.fetch('/.well-known/oauth-authorization-server/api/auth')).status).toBe(200);
  });
});

describe('sessions', () => {
  it('end after a fixed time, however much they are used', async () => {
    const a = await signedIn('Sessieduur');
    const before = (await a.web.session())!.session.expiresAt;
    expect((Date.parse(before) - Date.now()) / 1000).toBeLessThanOrEqual(SESSION_TTL_SECONDS);
    await asOwner(`update auth.sessions set updated_at = now() - interval '3 days', created_at = now() - interval '3 days', expires_at = now() + interval '1 day' where user_id = $1`, [a.userId]);
    const aged = (await a.web.session())!.session.expiresAt;
    await new Promise((r) => setTimeout(r, 1100));
    expect((await a.web.session())!.session.expiresAt).toBe(aged);
    expect(Date.parse(aged) - Date.now()).toBeLessThan(25 * 3_600_000);
    await asOwner(`update auth.sessions set expires_at = now() - interval '1 second' where user_id = $1`, [a.userId]);
    expect(await a.web.session()).toBeNull();
  });

  it('show the right time in any time zone', async () => {
    const a = await signedIn('Tijd');
    const access = await getMyAccess(await a.session());
    for (const at of [access.sessions[0]!.createdAt, access.passkeys[0]!.createdAt!]) expect(Math.abs(Date.parse(at) - Date.now())).toBeLessThan(60_000);
  });

  it('revoking one works at once and only for your own', async () => {
    const a = await signedIn('Intrekken');
    const other = browser();
    await other.signIn(a.passkey);
    const b = await signedIn('Ander');
    const [mine, theirs, others] = [await a.session(), await b.session(), (await other.session())!.session.id];
    expect((await getMyAccess(mine)).sessions.map((s) => [s.id, s.current]).sort()).toEqual([[mine.id, true], [others, false]].sort());
    await expect(revokeSession(theirs, { id: others })).rejects.toMatchObject({ code: 'not_found' });
    await expect(revokeSession(mine, { id: mine.id })).rejects.toMatchObject({ code: 'validation' });
    await revokeSession(mine, { id: others });
    expect(await other.session()).toBeNull();
    expect(await a.web.session()).not.toBeNull();

    await other.signIn(a.passkey);
    expect(await revokeOtherSessions(mine)).toEqual({ revoked: 1 });
    expect(await other.session()).toBeNull();
    expect(await b.web.session()).not.toBeNull();
  });

  it('a new sign-in takes over the administration and ends the session before it', async () => {
    const a = await signedIn('Overnemen');
    const old = await a.session();
    await asOwner('update auth.sessions set active_administration_id = $2 where id = $1', [old.id, a.administrationId]);
    await a.web.signIn(a.passkey);
    const now = await a.session();
    const b = await signedIn('Vreemde');
    expect(await replaceSession(await b.session(), { previousId: old.id })).toBe(false);
    expect(await replaceSession(now, { previousId: old.id })).toBe(true);
    const rows = (await asOwner('select id, active_administration_id from auth.sessions where user_id = $1', [a.userId])).rows;
    expect(rows).toEqual([{ id: now.id, active_administration_id: a.administrationId }]);
  });
});

describe('removing a passkey', () => {
  it('needs a recent sign-in, and never removes the last one', async () => {
    const a = await signedIn('Verwijderen');
    const session = await a.session();
    const [first] = (await getMyAccess(session)).passkeys;
    await expect(removePasskey(session, { id: first!.id })).rejects.toMatchObject({ code: 'validation' });
    await a.web.register(createSoftPasskey());
    await expect(removePasskey({ ...session, createdAt: new Date(Date.now() - 11 * 60_000) }, { id: first!.id })).rejects.toMatchObject({ code: 'forbidden' });
    const b = await signedIn('Buur');
    await expect(removePasskey(await b.session(), { id: first!.id })).rejects.toMatchObject({ code: 'not_found' });
    const ids = (await getMyAccess(session)).passkeys.map((p) => p.id);
    const results = await Promise.allSettled(ids.map((id) => removePasskey(session, { id })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await getMyAccess(session)).passkeys).toHaveLength(1);
  });

  it('makes that passkey useless', async () => {
    const a = await signedIn('Oude sleutel');
    const session = await a.session();
    await a.web.register(createSoftPasskey());
    await removePasskey(session, { id: (await getMyAccess(session)).passkeys[0]!.id });
    expect((await browser().signIn(a.passkey)).status).toBe(401);
  });
});

describe('disconnecting an MCP client', () => {
  const connect = async (userId: string, administrationId: string, clientId: string) => {
    await asOwner(`insert into auth.oauth_clients (id, client_id, name, redirect_uris, created_at, updated_at) values ($1, $2, 'Claude', array['https://claude.ai/x'], now(), now()) on conflict do nothing`, [randomUUID(), clientId]);
    await asOwner(`insert into auth.oauth_consents (id, client_id, user_id, reference_id, scopes, created_at, updated_at) values ($1, $2, $3, $4, array['openid', 'read', 'write'], now(), now())`, [randomUUID(), clientId, userId, administrationId]);
    await asOwner(`insert into auth.oauth_refresh_tokens (id, token, client_id, user_id, reference_id, scopes, created_at, expires_at) values ($1, $1, $2, $3, $4, array['read'], now(), now() + interval '30 days')`, [randomUUID(), clientId, userId, administrationId]);
    await asOwner(`insert into auth.verifications (id, identifier, value, expires_at, created_at, updated_at) values ($1, $1, $2, now() + interval '5 minutes', now(), now())`, [randomUUID(), JSON.stringify({ type: 'authorization_code', query: { client_id: clientId }, userId, referenceId: administrationId })]);
  };
  const call = async (o: { userId: string; administrationId: string; clientId: string }) =>
    (await fetch(`${server.url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await signAccessToken(o)}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_administration', arguments: {} } }),
    })).status;

  it('works at once, for that user and administration only', async () => {
    const clientId = `https://client.example.test/${randomUUID()}`;
    const [a, b] = [await createTenant('Koppeling A'), await createTenant('Koppeling B')];
    for (const t of [a, b]) await connect(t.userId, t.administrationId, clientId);
    const session: AccessSession = { id: 'x', userId: a.userId, createdAt: new Date() };
    expect((await getMyAccess(session)).clients).toEqual([
      expect.objectContaining({ clientId, name: 'Claude', administrationId: a.administrationId, administrationName: 'Koppeling A', scopes: ['read', 'write'], lastUsedAt: expect.any(String) }),
    ]);
    expect(await call({ ...a, clientId })).toBe(200);
    await expect(revokeClient(session, { clientId, administrationId: b.administrationId })).rejects.toMatchObject({ code: 'not_found' });
    await revokeClient(session, { clientId, administrationId: a.administrationId });
    // The access token itself is valid for ten minutes, but it opens nothing any more.
    expect(await call({ ...a, clientId })).toBe(401);
    expect(await call({ ...b, clientId })).toBe(200);
    expect((await getMyAccess(session)).clients).toEqual([]);
    const left = await asOwner<{ user_id: string }>('select user_id from auth.oauth_refresh_tokens where client_id = $1', [clientId]);
    expect(left.rows).toEqual([{ user_id: b.userId }]);
    const codes = await asOwner<{ value: string }>(`select value from auth.verifications where value like '%' || $1 || '%'`, [clientId]);
    expect(codes.rows.map((r) => (JSON.parse(r.value) as { userId: string }).userId)).toEqual([b.userId]);
  });
});

describe('limits on uploads and reading receipts', () => {
  const pdf = () => new TextEncoder().encode(`%PDF-1.4\n% ${randomUUID()}\n%%EOF`);
  it('past the reading limit the file is kept and can be filled in by hand', async () => {
    process.env.EXTRACTION_MOCK = '1';
    setRateLimitsForTests(true);
    const { ctx } = await createTenant('Leeslimiet');
    const { consume } = await import('../../src/lib/rate-limit');
    for (let i = 0; i < LIMITS.extractionHour.max; i++) consume('extractionHour', ctx.administrationId);
    const doc = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdf() });
    expect(doc.extraction?.status).toBe('pending');
    await expect(extractPurchaseDocument(ctx, { id: doc.id })).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('uploads are limited per user', async () => {
    setRateLimitsForTests(true);
    const { ctx } = await createTenant('Uploadlimiet');
    const { consume } = await import('../../src/lib/rate-limit');
    for (let i = 0; i < LIMITS.uploadUser.max; i++) consume('uploadUser', ctx.userId);
    await expect(uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdf(), extract: false })).rejects.toMatchObject({ code: 'rate_limited' });
  });
});
