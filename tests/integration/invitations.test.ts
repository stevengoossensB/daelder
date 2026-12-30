import '../helpers/storage';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { inspect, promisify } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as download } from '../../src/app/api/documenten/[id]/route';
import { closePools } from '../../src/db/pools';
import { getAuth } from '../../src/lib/auth';
import { resolveInvitation } from '../../src/lib/invitations';
import { printable, removeWaysIn } from '../../src/lib/known-user';
import { createRegistrationToken } from '../../src/lib/registration-tokens';
import { signDocumentUrl } from '../../src/lib/signed-url';
import { getStorage } from '../../src/lib/storage';
import { signUploadUrl } from '../../src/lib/upload-url';
import { revokeClient } from '../../src/services/access';
import { getAdministration, updateAdministration } from '../../src/services/administration';
import { listAuditLog } from '../../src/services/audit-log';
import { createContact } from '../../src/services/contacts';
import { type Ctx } from '../../src/services/context';
import { requestExport } from '../../src/services/export';
import { postJournalEntry } from '../../src/services/journal';
import { type OwnerSession, acceptInvitation, changeMemberRole, getMyRights, inviteMember, listMembers, removeMember, revokeInvitation } from '../../src/services/members';
import { type MembershipRole, ROLES } from '../../src/services/permissions';
import { requestDocumentUpload, uploadPurchaseDocument } from '../../src/services/purchases';
import { searchJournalEntries } from '../../src/services/reports';
import { mapDbError } from '../../src/services/run';
import { SoftBrowser, type SoftPasskey, createSoftPasskey, registrationResponse } from '../helpers/authenticator';
import { accountId, appClient, asOwner, createTenant, createUser, inAppTransaction, ownerUrl } from '../helpers/db';
import { startAppServer } from '../helpers/http-server';
import { startGuardedServer } from '../helpers/guarded-server';
import { addPerson, createSession, roleOf, tenantWithRoles, tokenOf } from '../helpers/members';
import { clientSql } from '../helpers/oauth';
import { pdfBytes } from '../helpers/purchases';
import { readZip } from '../helpers/zip';

// PLAN.md fase 12: letting somebody in, changing the role, taking the access away, and every way around it.

const REDIRECT = 'https://assistent.example/terug';
vi.mock('@better-auth/cimd/node', () => ({
  fetchClientMetadataResource: async (url: string) =>
    Response.json({ client_id: url, client_name: 'Claude', redirect_uris: ['https://assistent.example/terug'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: 'read write offline_access' }),
}));

let server: Awaited<ReturnType<typeof startGuardedServer>>;
/** On APP_URL, where the MCP endpoint looks for the keys of the tokens. */
let app: Awaited<ReturnType<typeof startAppServer>>;
beforeAll(async () => {
  server = await startGuardedServer();
  app = await startAppServer();
});
afterAll(async () => {
  await server.close();
  await app.close();
  await closePools();
});

const browser = () => new SoftBrowser(process.env.APP_URL ?? '', server.url);
const forbidden = { code: 'forbidden' };
const email = () => `${randomUUID().slice(0, 12)}@example.test`;
const ctxOf = (userId: string, administrationId: string): Ctx => ({ userId, administrationId, source: 'ui', requestId: randomUUID() });

async function ownerOf(name: string) {
  const t = await createTenant(name);
  return { ...t, session: await createSession(t.userId, { administrationId: t.administrationId }) };
}
type Owner = Awaited<ReturnType<typeof ownerOf>>;
const invite = async (o: Owner, over: Partial<Parameters<typeof inviteMember>[2]> = {}) => {
  const address = over.email ?? email();
  const made = await inviteMember(o.ctx, o.session, { name: 'Bo Boekhouder', role: 'bookkeeper', ...over, email: address });
  return { ...made, token: tokenOf(made.url), email: address };
};
/** What the cookie of this browser stands for on the server. */
const sessionOf = async (web: SoftBrowser): Promise<OwnerSession & { userId: string }> => {
  const s = (await web.session())!.session;
  const r = await asOwner<{ token: string }>('select token from auth.sessions where id = $1', [s.id]);
  return { token: r.rows[0]!.token, createdAt: new Date(s.createdAt), userId: s.userId };
};
/** Somebody without an account opens the link and makes a passkey. */
async function join(token: string): Promise<{ web: SoftBrowser; passkey: SoftPasskey; userId: string }> {
  const web = browser();
  const passkey = createSoftPasskey();
  const res = await web.register(passkey, token);
  expect(res.status, await res.clone().text()).toBe(200);
  expect((await web.signIn(passkey)).status).toBe(200);
  return { web, passkey, userId: (await sessionOf(web)).userId };
}

describe('an invitation', () => {
  it.each(['bookkeeper', 'preparer', 'viewer'] as const)('lets a new person in as %s, with a passkey of their own', async (role) => {
    const o = await ownerOf(`Uitnodigen ${role}`);
    const i = await invite(o, { role, name: 'Nieuw Persoon' });
    expect(new URL(i.url!)).toMatchObject({ pathname: '/uitnodiging', search: '', hash: expect.stringMatching(/^#token=[\w-]{43}$/) });
    expect(await resolveInvitation(i.token)).toEqual({ administrationName: `Uitnodigen ${role}`, name: 'Nieuw Persoon', email: i.email, role, invitedBy: `Uitnodigen ${role}`, hasAccount: false });
    // Nobody exists until the passkey is there.
    expect((await asOwner('select 1 from auth.users where email = $1', [i.email])).rowCount).toBe(0);
    const p = await join(i.token);
    expect(await getMyRights(ctxOf(p.userId, o.administrationId))).toMatchObject({ role: role, readOnlySince: null });
    const { members, invitations } = await listMembers(o.ctx);
    expect(members.map((m) => [m.name, m.role, m.isYou])).toEqual([[`Uitnodigen ${role}`, 'owner', true], ['Nieuw Persoon', role, false]]);
    expect(invitations).toEqual([]);
    const log = (await listAuditLog(o.ctx)).items.map((l) => [l.action, l.actorName]);
    expect(log).toEqual([['member.join', 'Nieuw Persoon'], ['member.invite', `Uitnodigen ${role}`]]);
  });

  it('is for seven days and is kept as a hash only', async () => {
    const o = await ownerOf('Hash');
    const i = await invite(o);
    const days = (new Date(i.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
    const row = await asOwner<{ all: string; token_hash: string }>('select i::text as all, token_hash from invitations i where id = $1', [i.id]);
    expect(row.rows[0]!.token_hash).toBe(createHash('sha256').update(i.token).digest('hex'));
    expect(row.rows[0]!.all).not.toContain(i.token);
    const log = await asOwner<{ all: string }>('select a::text as all from audit_log a where administration_id = $1', [o.administrationId]);
    expect(JSON.stringify(log.rows)).not.toContain(i.token);
    expect((await asOwner('select 1 from idempotency_keys where administration_id = $1 and response::text like $2', [o.administrationId, `%${i.token}%`])).rowCount).toBe(0);
  });

  it('works once', async () => {
    const o = await ownerOf('Eenmaal');
    const i = await invite(o);
    // Two people have the page open; the first to finish counts.
    const [one, two] = await Promise.all([browser().register(createSoftPasskey(), i.token), browser().register(createSoftPasskey(), i.token)]);
    expect([one.status, two.status].sort()).toEqual([200, 400]);
    expect(await resolveInvitation(i.token)).toBeNull();
    expect((await browser().register(createSoftPasskey(), i.token)).status).toBe(400);
    expect((await listMembers(o.ctx)).members).toHaveLength(2);
    expect((await asOwner('select 1 from auth.passkeys p join auth.users u on u.id = p.user_id where u.email = $1', [i.email])).rowCount).toBe(1);
  });

  it('refuses politely when somebody else finishes right after the first check of the link', async () => {
    const o = await ownerOf('Net te laat');
    const i = await invite(o);
    // The first check (guardPasskeyRegistration) has passed; this is the second, inside Better Auth.
    const plugin = getAuth().options.plugins.find((p) => p.id === 'passkey') as unknown as { options: { registration: { resolveUser: (a: { context: string }) => Promise<{ name: string }> } } };
    const { resolveUser } = plugin.options.registration;
    expect((await resolveUser({ context: i.token })).name).toBe(i.email);
    await join(i.token);
    await expect(resolveUser({ context: i.token })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('does not work once expired, revoked or replaced, also with the page already open', async () => {
    const o = await ownerOf('Ongeldig');
    const other = await createUser('Ander');
    const ends: [string, (i: { id: string; email: string }) => Promise<unknown>][] = [
      ['expired', (i) => asOwner(`update invitations set expires_at = now() where id = $1`, [i.id])],
      ['revoked', (i) => revokeInvitation(o.ctx, o.session, { id: i.id })],
      ['replaced', (i) => inviteMember(o.ctx, o.session, { name: 'Weer', email: i.email, role: 'viewer' })],
    ];
    for (const [why, end] of ends) {
      const i = await invite(o);
      const web = browser();
      const passkey = createSoftPasskey();
      const options = await web.fetch(`/api/auth/passkey/generate-register-options?context=${i.token}`);
      expect(options.status).toBe(200);
      await end(i);
      expect(await resolveInvitation(i.token), why).toBeNull();
      const late = await web.post('/api/auth/passkey/verify-registration', { response: registrationResponse(passkey, (await options.json()) as never, web.origin), name: 'Test' });
      expect(late.status, why).toBe(400);
      expect((await asOwner('select 1 from auth.users where email = $1', [i.email])).rowCount, why).toBe(0);
      await asOwner('update auth.users set email = $2 where id = $1', [other, i.email]);
      await expect(acceptInvitation(await createSession(other), { token: i.token }), why).rejects.toMatchObject({ message: expect.any(String) });
      expect(await roleOf(o.administrationId, other), why).toBeUndefined();
    }
    for (const garbage of ['', 'x', 'a'.repeat(43), "' or 1=1 --"]) expect(await resolveInvitation(garbage)).toBeNull();
  });

  it('gives access to its own administration only', async () => {
    const [o, x] = [await ownerOf('Van mij'), await ownerOf('Niet van mij')];
    const p = await join((await invite(o)).token);
    expect(await roleOf(x.administrationId, p.userId)).toBeUndefined();
    await expect(getAdministration(ctxOf(p.userId, x.administrationId))).rejects.toMatchObject(forbidden);
  });
});

describe('somebody who has an account already', () => {
  it('signs in and accepts, and keeps the other administration', async () => {
    const [o1, o2] = [await ownerOf('Klant een'), await ownerOf('Klant twee')];
    const first = await invite(o1);
    const p = await join(first.token);
    const second = await invite(o2, { email: first.email.toUpperCase(), role: 'preparer' });
    expect((await resolveInvitation(second.token))!.hasAccount).toBe(true);
    // The link never adds a passkey to an account that is there, signed in or not.
    expect((await browser().register(createSoftPasskey(), second.token)).status).toBe(400);
    expect((await p.web.register(createSoftPasskey(), second.token)).status).toBe(400);
    expect(await acceptInvitation(await sessionOf(p.web), { token: second.token })).toEqual({ administrationId: o2.administrationId });
    expect(await getMyRights(ctxOf(p.userId, o2.administrationId))).toMatchObject({ role: 'preparer', readOnlySince: null });
    expect(await getMyRights(ctxOf(p.userId, o1.administrationId))).toMatchObject({ role: 'bookkeeper', readOnlySince: null });
    await expect(acceptInvitation(await sessionOf(p.web), { token: second.token })).rejects.toBeTruthy();
    // Leaving one leaves the other.
    await removeMember(o1.ctx, o1.session, { userId: p.userId });
    expect(await roleOf(o2.administrationId, p.userId)).toBe('preparer');
  });

  it('is the only one who can accept: not somebody else with the link, a wrong or an expired session', async () => {
    const o = await ownerOf('Voor een ander');
    const guest = await createTenant('Genodigde');
    const address = (await asOwner<{ email: string }>('select email from auth.users where id = $1', [guest.userId])).rows[0]!.email;
    const i = await invite(o, { email: address });
    const stranger = await createTenant('Vreemde');
    await expect(acceptInvitation(await createSession(stranger.userId), { token: i.token })).rejects.toMatchObject(forbidden);
    await expect(acceptInvitation(o.session, { token: i.token })).rejects.toMatchObject(forbidden);
    await expect(acceptInvitation({ token: 'geen sessie' }, { token: i.token })).rejects.toMatchObject(forbidden);
    await expect(acceptInvitation(await createSession(guest.userId, { expired: true }), { token: i.token })).rejects.toMatchObject(forbidden);
    // A link for a new person does not land on whoever is signed in.
    const web = browser();
    const passkey = createSoftPasskey();
    await web.register(passkey, (await invite(await ownerOf('Elders'))).token);
    await web.signIn(passkey);
    expect((await web.register(createSoftPasskey(), (await invite(o)).token)).status).toBe(409);
    expect((await listMembers(o.ctx)).members).toHaveLength(1);
    await acceptInvitation(await createSession(guest.userId), { token: i.token });
    expect(await roleOf(o.administrationId, guest.userId)).toBe('bookkeeper');
  });
});

describe('the owner', () => {
  it('cannot invite somebody who is in already, or as owner; a second owner is made afterwards', async () => {
    const o = await ownerOf('Tweede eigenaar');
    const p = await addPerson(o.administrationId, 'viewer');
    const address = (await asOwner<{ email: string }>('select email from auth.users where id = $1', [p.userId])).rows[0]!.email;
    await expect(invite(o, { email: address })).rejects.toMatchObject({ message: expect.stringMatching(/al toegang/) });
    await expect(inviteMember(o.ctx, o.session, { name: 'x', email: email(), role: 'owner' as never })).rejects.toMatchObject({ code: 'validation' });
    await changeMemberRole(o.ctx, o.session, { userId: p.userId, role: 'owner' });
    expect(await roleOf(o.administrationId, p.userId)).toBe('owner');
    await inviteMember(p.ctx, p.session, { name: 'Via de tweede', email: email(), role: 'viewer' });
  });

  it('stays when they are the last one', async () => {
    const o = await ownerOf('Laatste eigenaar');
    await addPerson(o.administrationId, 'bookkeeper');
    await expect(removeMember(o.ctx, o.session, { userId: o.userId })).rejects.toMatchObject({ message: expect.stringMatching(/eigenaar/) });
    for (const role of ROLES.filter((r) => r !== 'owner')) await expect(changeMemberRole(o.ctx, o.session, { userId: o.userId, role })).rejects.toMatchObject({ message: expect.stringMatching(/eigenaar/) });
    expect(await roleOf(o.administrationId, o.userId)).toBe('owner');
  });

  it('stays too when two owners remove each other at the same moment', async () => {
    for (let n = 0; n < 5; n++) {
      const o = await ownerOf(`Tegelijk ${n}`);
      const p = await addPerson(o.administrationId, 'owner');
      const results = await Promise.allSettled([removeMember(o.ctx, o.session, { userId: p.userId }), removeMember(p.ctx, p.session, { userId: o.userId })]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect((await asOwner(`select 1 from memberships where administration_id = $1 and role = 'owner'`, [o.administrationId])).rowCount).toBe(1);
    }
  });

  it('needs a recent sign-in to let somebody in, not to take access away', async () => {
    const o = await ownerOf('Oude sessie');
    const p = await addPerson(o.administrationId, 'viewer');
    const i = await invite(o);
    const old = await createSession(o.userId, { minutesAgo: 11 });
    const recent = { code: 'forbidden', details: [{ code: 'recent_sign_in' }] };
    await expect(inviteMember(o.ctx, old, { name: 'x', email: email(), role: 'viewer' })).rejects.toMatchObject(recent);
    await expect(changeMemberRole(o.ctx, old, { userId: p.userId, role: 'owner' })).rejects.toMatchObject(recent);
    // The database looks for itself, whatever the app says the time was.
    const lie = { ...old, createdAt: new Date() };
    await expect(inviteMember(o.ctx, lie, { name: 'x', email: email(), role: 'viewer' })).rejects.toMatchObject(forbidden);
    await expect(changeMemberRole(o.ctx, lie, { userId: p.userId, role: 'owner' })).rejects.toMatchObject(forbidden);
    await revokeInvitation(o.ctx, old, { id: i.id });
    await removeMember(o.ctx, old, { userId: p.userId });
    expect(await roleOf(o.administrationId, p.userId)).toBeUndefined();
  });

  it('reaches nobody of another administration', async () => {
    const [o, x] = [await ownerOf('Mijn mensen'), await ownerOf('Andere mensen')];
    const theirs = await addPerson(x.administrationId, 'viewer');
    const i = await invite(x);
    await expect(changeMemberRole(o.ctx, o.session, { userId: theirs.userId, role: 'owner' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(removeMember(o.ctx, o.session, { userId: theirs.userId })).rejects.toMatchObject({ code: 'not_found' });
    await expect(revokeInvitation(o.ctx, o.session, { id: i.id })).rejects.toMatchObject({ code: 'not_found' });
    const claim = { ...o.ctx, administrationId: x.administrationId };
    for (const attempt of [() => listMembers(claim), () => listAuditLog(claim), () => inviteMember(claim, o.session, { name: 'x', email: email(), role: 'viewer' }), () => removeMember(claim, o.session, { userId: theirs.userId })]) await expect(attempt()).rejects.toMatchObject(forbidden);
    expect(await roleOf(x.administrationId, theirs.userId)).toBe('viewer');
    expect(await resolveInvitation(i.token)).not.toBeNull();
    expect(JSON.stringify(await listMembers(o.ctx))).not.toContain(theirs.userId);
  });

  it('who is no longer owner has no open links left', async () => {
    const o = await ownerOf('Was eigenaar');
    const p = await addPerson(o.administrationId, 'owner');
    const i = await inviteMember(p.ctx, p.session, { name: 'x', email: email(), role: 'bookkeeper' });
    await changeMemberRole(o.ctx, o.session, { userId: p.userId, role: 'viewer' });
    expect(await resolveInvitation(tokenOf(i.url))).toBeNull();
    await expect(inviteMember(p.ctx, p.session, { name: 'x', email: email(), role: 'viewer' })).rejects.toMatchObject(forbidden);
  });
});

describe('a role that changed', () => {
  it('counts from the next request on', async () => {
    const o = await ownerOf('Andere rol');
    const p = await addPerson(o.administrationId, 'viewer');
    await expect(createContact(p.ctx, { companyName: 'x' })).rejects.toMatchObject(forbidden);
    await changeMemberRole(o.ctx, o.session, { userId: p.userId, role: 'preparer' });
    await createContact(p.ctx, { companyName: 'x' });
    await changeMemberRole(o.ctx, o.session, { userId: p.userId, role: 'viewer' });
    await expect(createContact(p.ctx, { companyName: 'y' })).rejects.toMatchObject(forbidden);
    const top = (await listAuditLog(p.ctx)).items[0]!;
    expect(top).toMatchObject({ action: 'member.change_role', actorName: 'Andere rol', description: 'Rol gewijzigd', details: 'viewer, Klaarzetten wordt Alleen lezen' });
  });
});

describe('access that is taken away', () => {
  const post = (path: string, form: Record<string, string>) => browser().fetch(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ resource: `${process.env.APP_URL}/mcp`, ...form }).toString() });

  /** Connects an app with the real OAuth flow. Returns the tokens and a code that was not used yet. */
  async function connectApp(web: SoftBrowser, clientId: string) {
    const authorize = async () => {
      const verifier = randomBytes(32).toString('base64url');
      const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: 'read write offline_access', state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${process.env.APP_URL}/mcp` });
      const res = await web.fetch(`/api/auth/oauth2/authorize?${query}`);
      return { page: new URL(res.headers.get('location') ?? ((await res.json()) as { url: string }).url, web.origin), verifier };
    };
    const redeem = (a: { page: URL; verifier: string }) => post('/api/auth/oauth2/token', { grant_type: 'authorization_code', code: a.page.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: a.verifier });
    const first = await authorize();
    const consent = await web.post('/api/auth/oauth2/consent', { accept: true, scope: 'read write offline_access', oauth_query: first.page.search.slice(1) });
    expect(consent.status, await consent.clone().text()).toBe(200);
    first.page = new URL(((await consent.json()) as { url: string }).url);
    const tokens = (await (await redeem(first)).json()) as { access_token: string; refresh_token: string };
    const unused = await authorize();
    expect(unused.page.searchParams.get('code')).toBeTruthy();
    return { ...tokens, redeemUnused: () => redeem(unused), refresh: () => post('/api/auth/oauth2/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }) };
  }
  const mcp = async (accessToken: string) => {
    const client = new Client({ name: 't', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${app.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
    const res = await client.callTool({ name: 'get_administration', arguments: {} });
    await client.close();
    return res;
  };

  it('stops the open session, the connected app and its links at once, and stays gone after a new invitation', async () => {
    const o = await ownerOf('Intrekken');
    const i = await invite(o);
    const p = await join(i.token);
    const ctx = ctxOf(p.userId, o.administrationId);
    const clientId = `https://assistent.example/${randomUUID()}.json`;
    const linked = await connectApp(p.web, clientId);
    expect((await mcp(linked.access_token)).isError).toBeFalsy();
    const doc = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdfBytes(), extract: false });
    const link = () => download(new Request(signDocumentUrl({ userId: p.userId, administrationId: o.administrationId, documentId: doc.documentId!, clientId }).url), { params: Promise.resolve({ id: doc.documentId! }) });
    const upload = signUploadUrl({ userId: p.userId, administrationId: o.administrationId, clientId }).url;
    const send = () => browser().fetch(`${new URL(upload).pathname}${new URL(upload).search}&filename=bon.pdf`, { method: 'POST', body: `%PDF-1.4 ${randomUUID()}` });
    expect((await link()).status).toBe(200);
    expect((await send()).status).toBe(201);
    await asOwner('update auth.sessions set active_administration_id = $2 where user_id = $1', [p.userId, o.administrationId]);

    await removeMember(o.ctx, o.session, { userId: p.userId });

    await expect(getAdministration(ctx)).rejects.toMatchObject(forbidden);
    await expect(createContact(ctx, { companyName: 'x' })).rejects.toMatchObject(forbidden);
    expect((await asOwner('select active_administration_id from auth.sessions where user_id = $1', [p.userId])).rows).toEqual([{ active_administration_id: null }]);
    const gone = async (when: string) => {
      await expect(mcp(linked.access_token), when).rejects.toThrow();
      expect((await linked.refresh()).status, when).toBe(400);
      expect((await linked.redeemUnused()).status, when).toBeGreaterThanOrEqual(400);
      expect((await link()).status, when).toBe(403);
      expect((await send()).status, when).toBe(403);
    };
    await gone('after the removal');

    // Back in: the person is, what was connected before is not.
    const again = await invite(o, { email: i.email, role: 'viewer' });
    expect((await resolveInvitation(again.token))!.hasAccount).toBe(true);
    await acceptInvitation(await sessionOf(p.web), { token: again.token });
    expect(await getMyRights(ctx)).toMatchObject({ role: 'viewer', readOnlySince: null });
    await gone('after a new invitation');
  });

  it('leaves the app connected to another administration alone', async () => {
    const [o, x] = [await ownerOf('Koppeling weg'), await ownerOf('Koppeling blijft')];
    const i = await invite(o);
    const p = await join(i.token);
    const second = await invite(x, { email: i.email });
    const session = await sessionOf(p.web);
    await acceptInvitation(session, { token: second.token });
    await asOwner('update auth.sessions set active_administration_id = $2 where user_id = $1', [p.userId, x.administrationId]);
    const linked = await connectApp(p.web, `https://assistent.example/${randomUUID()}.json`);
    await removeMember(o.ctx, o.session, { userId: p.userId });
    expect((await mcp(linked.access_token)).structuredContent).toMatchObject({ id: x.administrationId });
    expect((await linked.refresh()).status).toBe(200);
  });

  it('keeps the bookings, with the name', async () => {
    const o = await ownerOf('Boekingen blijven');
    const p = await addPerson(o.administrationId, 'bookkeeper', 'Vertrokken Persoon');
    await postJournalEntry(p.ctx, { date: '2026-06-01', description: 'Van toen', lines: [{ ledgerAccountId: await accountId(o.administrationId, '1000'), amountCents: 5 }, { ledgerAccountId: await accountId(o.administrationId, '0510'), amountCents: -5 }] });
    await removeMember(o.ctx, o.session, { userId: p.userId });
    expect((await searchJournalEntries(o.ctx)).items[0]).toMatchObject({ description: 'Van toen', createdByName: 'Vertrokken Persoon' });
    expect((await listAuditLog(o.ctx)).items.map((l) => l.actorName)).toEqual(['Boekingen blijven', 'Vertrokken Persoon']);
  });
});

describe('the app role in the database', () => {
  const denied = { code: '42501' };

  it('cannot write to memberships or invitations, whoever it says it is', async () => {
    const { administrationId, people } = await tenantWithRoles('Directe SQL');
    for (const role of ROLES) {
      const c = { userId: people[role].userId, administrationId };
      const statements: [string, unknown[]][] = [
        [`update memberships set role = 'owner' where user_id = $1`, [c.userId]],
        [`insert into memberships (administration_id, user_id, role) values ($1, 'iemand', 'owner')`, [administrationId]],
        [`delete from memberships where user_id = $1`, [people.viewer.userId]],
        [`insert into memberships select * from memberships where user_id = $1 on conflict (administration_id, user_id) do update set role = 'owner'`, [c.userId]],
        [`insert into invitations (administration_id, name, email, role, token_hash, created_by_user_id, expires_at) values ($1, 'x', 'x@example.test', 'bookkeeper', $2, $3, now() + interval '1 day')`, [administrationId, 'ab'.repeat(32), c.userId]],
        [`update invitations set role = 'bookkeeper'`, []],
        [`delete from invitations`, []],
        [`truncate memberships`, []],
        [`alter table memberships disable row level security`, []],
        [`set role frugalbird_auth`, []],
      ];
      for (const [text, values] of statements) expect(await inAppTransaction(c, async (q) => void (await q.query(text, values))), `${role}: ${text}`).toMatchObject(denied);
      expect(await roleOf(administrationId, c.userId)).toBe(role);
    }
  });

  it('gets nowhere with the functions without the session of an owner, also with a forged app.user_id', async () => {
    const { administrationId, people } = await tenantWithRoles('Vervalste context');
    const elsewhere = await ownerOf('Eigenaar elders');
    const expired = await createSession(people.owner.userId, { expired: true });
    const hash = randomBytes(32).toString('hex');
    const calls = (token: string | null, target: string): [string, unknown[]][] => [
      [`select * from app.create_invitation($1, 'x', 'x@example.test', 'bookkeeper', $2)`, [token, hash]],
      [`select app.change_member_role($1, $2, 'owner')`, [token, target]],
      [`select app.remove_member($1, $2)`, [token, target]],
      [`select app.revoke_invitation($1, uuidv7())`, [token]],
    ];
    for (const role of ['bookkeeper', 'preparer', 'viewer'] as MembershipRole[]) {
      const me = people[role];
      const attempts: [string, string, string | null][] = [
        ['as myself, own session', me.userId, me.session.token],
        ['as the owner, own session', people.owner.userId, me.session.token],
        ['as the owner, no session', people.owner.userId, null],
        ['as the owner, made-up session', people.owner.userId, 'verzonnen'],
        ['as the owner, expired session', people.owner.userId, expired.token],
        ['as the owner, the owner of another administration', people.owner.userId, elsewhere.session.token],
        ['as that owner', elsewhere.userId, elsewhere.session.token],
        ['as nobody', '', me.session.token],
      ];
      for (const [why, userId, token] of attempts)
        for (const [text, values] of calls(token, me.userId)) expect(await inAppTransaction({ userId, administrationId }, async (q) => void (await q.query(text, values))), `${role}, ${why}: ${text}`).toMatchObject(denied);
      expect(await roleOf(administrationId, me.userId)).toBe(role);
    }
    // The real owner, without an administration on the transaction.
    for (const [text, values] of calls(people.owner.session.token, people.viewer.userId)) expect(await inAppTransaction({ userId: people.owner.userId }, async (q) => void (await q.query(text, values)))).toMatchObject(denied);
  });

  it('cannot use an invitation or the helpers, nor read a session to borrow', async () => {
    const o = await ownerOf('Niet voor de app');
    const i = await invite(o);
    const hash = createHash('sha256').update(i.token).digest('hex');
    const session = o.session.token;
    const texts = [
      `select app.accept_invitation('${hash}', '${session}')`,
      `select app.register_invited_user('${hash}', 'nieuw')`,
      `select * from app.invitation_by_token('${hash}')`,
      `select app.session_user_id('${session}', false)`,
      `select app.assert_owner_session('${session}', false)`,
      `select app.assert_other_owner('${o.administrationId}', 'x')`,
      `select app.lock_invitation('${hash}')`,
      `select app.join_administration(i, '${o.userId}') from invitations i`,
      `select app.has_account('x')`,
      `select token from auth.sessions`,
      `insert into auth.sessions (id, token, user_id, created_at, updated_at, expires_at) values ('x', 'x', '${o.userId}', now(), now(), now() + interval '1 day')`,
      `select * from auth.passkeys`,
    ];
    for (const text of texts) expect(await inAppTransaction({ userId: o.userId, administrationId: o.administrationId }, async (q) => void (await q.query(text))), text).toMatchObject(denied);
  });

  it('sees the invitations of the active administration only', async () => {
    const [o, x] = [await ownerOf('Ziet eigen'), await ownerOf('Andermans')];
    await invite(o);
    await invite(x);
    const c = await appClient();
    try {
      const all = async () => (await c.query<{ administration_id: string }>('select distinct administration_id from invitations')).rows.map((r) => r.administration_id);
      expect(await all()).toEqual([]);
      await c.query('begin');
      await c.query(`select set_config('app.administration_id', $1, true)`, [o.administrationId]);
      expect(await all()).toEqual([o.administrationId]);
      expect((await c.query('select 1 from invitations where administration_id = $1', [x.administrationId])).rowCount).toBe(0);
      await c.query('rollback');
    } finally {
      await c.end();
    }
  });
});

describe('the export', () => {
  it('has the people, not the hash of a link', async () => {
    const o = await ownerOf('Export');
    await invite(o);
    const made = await requestExport(o.ctx, { kind: 'tables_csv' });
    const row = await asOwner<{ storage_key: string }>('select storage_key from documents where id = $1', [made.id]);
    const bytes = await getStorage().get(row.rows[0]!.storage_key);
    const files = new Map([...readZip(bytes)].map(([name, data]) => [name, Buffer.from(data).toString('utf8')]));
    const csv = files.get('invitations.csv')!;
    expect(csv).toContain('Bo Boekhouder');
    expect(csv).not.toContain('token_hash');
    expect(csv).not.toMatch(/[0-9a-f]{64}/);
  });
});

// What the security review of phase 12 found.
describe('after the review', () => {
  it('an export has no link that works for whoever has it', async () => {
    const o = await ownerOf('Export links');
    const p = await addPerson(o.administrationId, 'preparer');
    const v = await addPerson(o.administrationId, 'viewer');
    const { uploadUrl } = await requestDocumentUpload({ ...p.ctx, source: 'mcp' }, { idempotencyKey: 'link' });
    const made = await requestExport(v.ctx, { kind: 'tables_csv' });
    const row = await asOwner<{ storage_key: string }>('select storage_key from documents where id = $1', [made.id]);
    const text = [...readZip(await getStorage().get(row.rows[0]!.storage_key)).values()].map((b) => b.toString('utf8')).join('\n');
    expect(text).toContain('purchase_document.request_upload');
    for (const part of ['/api/uploads', new URL(uploadUrl).searchParams.get('s') ?? 'geen handtekening', '/api/documenten/']) expect(text).not.toContain(part);
  });

  it('a new invitation gives no access to a session from before', async () => {
    const o = await ownerOf('Gestolen laptop');
    const i = await invite(o);
    const p = await join(i.token);
    const phone = browser();
    await phone.signIn(p.passkey);
    await removeMember(o.ctx, o.session, { userId: p.userId });
    const again = await invite(o, { email: i.email });
    await acceptInvitation(await sessionOf(phone), { token: again.token });
    expect((await phone.session())?.user.id).toBe(p.userId);
    expect(await p.web.session()).toBeNull();
  });

  it('removing somebody goes together with that person disconnecting an app', async () => {
    const o = await ownerOf('Tegelijk ontkoppelen');
    for (let n = 0; n < 12; n++) {
      const p = await addPerson(o.administrationId, 'viewer');
      const clientId = `https://assistent.example/${randomUUID()}.json`;
      await asOwner(clientSql(clientId, `${process.env.APP_URL}/mcp`));
      await asOwner(`insert into auth.oauth_consents (id, client_id, user_id, reference_id, scopes, created_at, updated_at) values ($1, $2, $3, $4, '{read}', now(), now())`, [randomUUID(), clientId, p.userId, o.administrationId]);
      const [removed, disconnected] = await Promise.allSettled([
        removeMember(o.ctx, o.session, { userId: p.userId }),
        revokeClient({ id: p.session.id, userId: p.userId, createdAt: new Date() }, { clientId, administrationId: o.administrationId }),
      ]);
      expect(removed).toMatchObject({ status: 'fulfilled' });
      // Too late is fine, a deadlock is not.
      if (disconnected.status === 'rejected') expect(disconnected.reason).toMatchObject({ code: 'not_found' });
    }
  });

  it('the last owner also stays with an old snapshot', async () => {
    const o = await ownerOf('Oude momentopname');
    const p = await addPerson(o.administrationId, 'owner');
    const c = await appClient();
    try {
      await c.query('begin isolation level repeatable read');
      await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [o.userId, o.administrationId]);
      await expect(c.query('select app.remove_member($1, $2)', [o.session.token, p.userId])).rejects.toMatchObject({ code: '42501' });
      await c.query('rollback');
    } finally {
      await c.end();
    }
  });

  it('a name of a passkey that cannot be stored does not use up the link', async () => {
    const o = await ownerOf('Rare naam');
    const i = await invite(o);
    for (const [name, transports] of [['x\u0000y'], ['x'.repeat(101)], [5], ['x', ['a\u0000b']], ['x', 'usb'], ['x', [5]]] as [unknown, unknown?][]) {
      const web = browser();
      const options = await web.fetch(`/api/auth/passkey/generate-register-options?context=${i.token}`);
      const response = registrationResponse(createSoftPasskey(), (await options.json()) as never, web.origin);
      if (transports !== undefined) Object.assign(response.response, { transports });
      expect((await web.post('/api/auth/passkey/verify-registration', { response, name })).status).toBe(400);
    }
    await join(i.token);
  });

  it('an error of the database does not repeat the values of the query', () => {
    const e = mapDbError(new DrizzleQueryError('select app.create_invitation($1)', ['geheim-token'], new Error('canceling statement'))) as Error;
    expect(e.message).toBe('Database query failed: canceling statement');
    expect(inspect(e, { depth: 5 })).not.toContain('geheim-token');
  });

  it('accepting needs a recent sign-in, or a lost laptop could do it and end the other sessions', async () => {
    const o = await ownerOf('Oude sessie accepteert');
    const guest = await createTenant('Genodigde met laptop');
    const address = (await asOwner<{ email: string }>('select email from auth.users where id = $1', [guest.userId])).rows[0]!.email;
    const i = await invite(o, { email: address });
    const fresh = await createSession(guest.userId);
    await expect(acceptInvitation(await createSession(guest.userId, { minutesAgo: 11 }), { token: i.token })).rejects.toMatchObject({ code: 'forbidden', details: [{ code: 'recent_sign_in' }] });
    await acceptInvitation(fresh, { token: i.token });
    expect((await asOwner<{ id: string }>('select id from auth.sessions where user_id = $1', [guest.userId])).rows).toEqual([{ id: fresh.id }]);
  });

  it('an invitation never adds a passkey to an account the server vouched for', async () => {
    const [a, b] = [await ownerOf('Kaapt adres'), await ownerOf('Nodigt de echte uit')];
    // A claims the address with an invitation of their own; the server makes a new link for the real person.
    const claimed = await invite(a);
    const fake = await join(claimed.token);
    const db = new pg.Client({ connectionString: ownerUrl() });
    await db.connect();
    try {
      await removeWaysIn(db, fake.userId);
      const link = await createRegistrationToken(db, fake.userId);
      // Before it is used, A takes the account out and invites it again.
      await removeMember(a.ctx, a.session, { userId: fake.userId });
      const again = await invite(a, { email: claimed.email });
      expect((await resolveInvitation(again.token))!.hasAccount).toBe(true);
      expect((await browser().register(createSoftPasskey(), again.token)).status).toBe(400);
      const web = browser();
      const real = createSoftPasskey();
      expect((await web.register(real, link)).status).toBe(200);
      expect((await web.signIn(real)).status).toBe(200);
      await acceptInvitation(await sessionOf(web), { token: (await invite(b, { email: claimed.email })).token });
      expect((await asOwner('select 1 from auth.passkeys where user_id = $1', [fake.userId])).rowCount).toBe(1);
    } finally {
      await db.end();
    }
  });

  it('an account that is used again for an invitation has nothing left from before', async () => {
    const o = await ownerOf('Hergebruik');
    const left = await createUser('Oud');
    const address = `${left}@example.test`.toLowerCase();
    await asOwner('update auth.users set email = $2, email_verified = false where id = $1', [left, address]);
    const session = await createSession(left);
    const db = new pg.Client({ connectionString: ownerUrl() });
    await db.connect();
    const link = await createRegistrationToken(db, left).finally(() => db.end());
    const p = await join((await invite(o, { email: address })).token);
    expect(p.userId).toBe(left);
    expect((await asOwner('select 1 from auth.sessions where id = $1', [session.id])).rowCount).toBe(0);
    expect((await browser().register(createSoftPasskey(), link)).status).toBe(400);
  });

  it('a name has no control characters', async () => {
    const o = await ownerOf('Stuurtekens');
    await expect(invite(o, { name: 'x\u001b[2Jy' })).rejects.toMatchObject({ code: 'validation' });
  });

  it('a sign-in during the removal of the passkeys does not end in a session', async () => {
    const p = await join((await invite(await ownerOf('Net op tijd'))).token);
    const db = new pg.Client({ connectionString: ownerUrl() });
    await db.connect();
    let busy = true;
    const loops = [1, 2, 3, 4].map(async () => {
      const web = browser();
      while (busy) await web.signIn(p.passkey);
    });
    try {
      await new Promise((r) => setTimeout(r, 200));
      await removeWaysIn(db, p.userId);
      busy = false;
      await Promise.all(loops);
      expect((await db.query('select 1 from auth.sessions where user_id = $1', [p.userId])).rowCount).toBe(0);
    } finally {
      busy = false;
      await db.end();
    }
  });

  it('a passkey added during the removal does not stay', async () => {
    const p = await join((await invite(await ownerOf('Net op tijd een passkey'))).token);
    const db = new pg.Client({ connectionString: ownerUrl() });
    await db.connect();
    let busy = true;
    let added = 0;
    const loops = [1, 2, 3, 4].map(async () => {
      while (busy) {
        const options = await p.web.fetch('/api/auth/passkey/generate-register-options');
        if (options.status !== 200) return;
        const response = registrationResponse(createSoftPasskey(), (await options.json()) as never, p.web.origin);
        if ((await p.web.post('/api/auth/passkey/verify-registration', { response, name: 'Extra' })).status === 200) added++;
      }
    });
    try {
      await new Promise((r) => setTimeout(r, 200));
      await removeWaysIn(db, p.userId);
      busy = false;
      await Promise.all(loops);
      expect(added).toBeGreaterThan(0);
      expect((await db.query('select 1 from auth.passkeys where user_id = $1', [p.userId])).rowCount).toBe(0);
    } finally {
      busy = false;
      await db.end();
    }
  });

  it('gives no new link while somebody keeps coming back in', async () => {
    const asked: string[] = [];
    const db = { query: async (q: string) => (asked.push(q), { rowCount: 1, rows: [{}] }) } as unknown as pg.Client;
    await expect(removeWaysIn(db, 'usr_x', 0)).rejects.toThrow('Stop the app');
    // The address does not count as checked, so the next run asks again.
    expect(asked.filter((q) => /^update auth\.users/.test(q) && q.includes('email_verified'))).toEqual([]);
  });

  it('shows names in a terminal without what they could do there', () => {
    expect(printable('Jan\u001b[2J\u009b\u202e é')).toBe('"Jan\\u001b[2J\\u{9b}\\u{202e} é"');
  });

  it('create-user asks what to do with an account from an invitation', async () => {
    const o = await ownerOf('Adres van een ander');
    const i = await invite(o);
    const p = await join(i.token);
    const run = (...extra: string[]) =>
      promisify(execFile)('pnpm', ['exec', 'tsx', 'scripts/create-user.ts', '--email', i.email.toUpperCase(), '--name', 'Echte Persoon', ...extra], { env: { ...process.env, DATABASE_OWNER_URL: ownerUrl() } }).then((r) => ({ code: 0, out: r.stdout }), (e: { code: number; stderr: string }) => ({ code: e.code, out: e.stderr }));
    const asked = await run();
    expect(asked).toMatchObject({ code: 1, out: expect.stringContaining('--remove-passkeys') });
    expect(asked.out).toContain('Adres van een ander');
    expect(await p.web.session()).not.toBeNull();
    const made = await run('--remove-passkeys');
    expect(made.code, made.out).toBe(0);
    expect(await p.web.session()).toBeNull();
    expect((await browser().signIn(p.passkey)).status).not.toBe(200);
    const real = createSoftPasskey();
    const web = browser();
    expect((await web.register(real, /token=(\S+)/.exec(made.out)![1])).status).toBe(200);
    expect((await web.signIn(real)).status).toBe(200);
    expect((await sessionOf(web)).userId).toBe(p.userId);
    // Vouched for now, so the next link is not a question any more.
    expect((await run()).code).toBe(0);
  });
});

it('settings stay out of reach of a bookkeeper', async () => {
  const { people } = await tenantWithRoles('Instellingen');
  await expect(updateAdministration(people.bookkeeper.ctx, { iban: 'NL91ABNA0417164300' })).rejects.toMatchObject(forbidden);
});
