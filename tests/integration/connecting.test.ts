import '../helpers/storage';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as download } from '../../src/app/api/documenten/[id]/route';
import { authPool, closePools } from '../../src/db/pools';
import { contentDisposition } from '../../src/lib/content-disposition';
import { type Extractor, mockExtractor, setExtractor } from '../../src/lib/extraction';
import { allowClientLookup, removeUnusedClients } from '../../src/lib/mcp-clients';
import { LIMITS, setRateLimitsForTests } from '../../src/lib/rate-limit';
import { createRegistrationToken } from '../../src/lib/registration-tokens';
import { signDocumentUrl } from '../../src/lib/signed-url';
import { signUploadUrl } from '../../src/lib/upload-url';
import { revokeClient } from '../../src/services/access';
import { importBankFile } from '../../src/services/bank';
import { requestExport } from '../../src/services/export';
import { uploadLedgerFile } from '../../src/services/ledger-import';
import { extractPurchaseDocument, uploadPurchaseDocument } from '../../src/services/purchases';
import { SoftBrowser, createSoftPasskey } from '../helpers/authenticator';
import { asOwner, createTenant } from '../helpers/db';
import { startGuardedServer } from '../helpers/guarded-server';
import { answer } from '../helpers/purchases';

// The findings of the security review of phase 8 about connecting apps, links and work before the role check.

const REDIRECT = 'https://assistent.example/terug';
const fetched = vi.hoisted(() => ({ urls: [] as string[] }));
// Documents of clients on the internet: every address has one, except below onbekend.example.
vi.mock('@better-auth/cimd/node', () => ({
  fetchClientMetadataResource: async (url: string) => {
    fetched.urls.push(url);
    if (url.includes('onbekend.example')) throw new TypeError('no such host');
    return Response.json(
      { client_id: url, client_name: 'Claude', redirect_uris: ['https://assistent.example/terug'], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: 'read write offline_access' },
      { headers: { 'cache-control': 'max-age=0' } },
    );
  },
}));

let server: Awaited<ReturnType<typeof startGuardedServer>>;
beforeAll(async () => {
  server = await startGuardedServer();
});
afterEach(() => {
  setRateLimitsForTests(undefined);
  setExtractor(null);
});
afterAll(async () => {
  await server.close();
  await closePools();
});

const browser = () => new SoftBrowser(process.env.APP_URL ?? '', server.url);
const newClient = () => `https://assistent.example/${randomUUID()}.json`;
const SCOPE = 'read write offline_access';

async function signedIn(name: string) {
  const tenant = await createTenant(name);
  const web = browser();
  const passkey = createSoftPasskey();
  expect((await web.register(passkey, await createRegistrationToken(authPool(), tenant.userId))).status).toBe(200);
  expect((await web.signIn(passkey)).status).toBe(200);
  return { ...tenant, web, passkey };
}
const age = (userId: string, minutes: number) => asOwner(`update auth.sessions set created_at = now() - make_interval(mins => $2) where user_id = $1`, [userId, minutes]);

/** Starts connecting; returns the page the browser is sent to. */
async function authorize(web: SoftBrowser, clientId: string, extra: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: SCOPE, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${process.env.APP_URL}/mcp`, ...extra });
  const res = await web.fetch(`/api/auth/oauth2/authorize?${query}`);
  const location = res.headers.get('location') ?? ((await res.json()) as { url?: string }).url;
  return { status: res.status, page: location ? new URL(location, web.origin) : null, verifier };
}
const consent = (web: SoftBrowser, page: URL, extra: object = {}) => web.post('/api/auth/oauth2/consent', { accept: true, scope: SCOPE, oauth_query: page.search.slice(1), ...extra });
const token = (form: Record<string, string>) =>
  browser().fetch('/api/auth/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ resource: `${process.env.APP_URL}/mcp`, ...form }).toString() });

async function connect(web: SoftBrowser, clientId: string): Promise<string> {
  const { page, verifier } = await authorize(web, clientId);
  expect(page?.pathname).toBe('/toestemming');
  const res = await consent(web, page!);
  expect(res.status).toBe(200);
  const code = new URL(((await res.json()) as { url: string }).url).searchParams.get('code')!;
  const tokens = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
  expect(tokens.status).toBe(200);
  return ((await tokens.json()) as { refresh_token: string }).refresh_token;
}

describe('connecting an app', () => {
  it('works after a recent sign-in, and asks for the passkey after that', async () => {
    const a = await signedIn('Koppelen');
    const clientId = newClient();
    await connect(a.web, clientId);
    // Also for an app that was allowed before, or a stolen session could collect a new code without a question.
    expect((await authorize(a.web, clientId)).page?.origin).toBe('https://assistent.example');
    await age(a.userId, 6);
    for (const extra of [{}, { max_age: '9999999' }, { max_age: 'x' }, { max_age: '-1' }] as Record<string, string>[]) {
      const { page } = await authorize(a.web, clientId, extra);
      expect(page?.searchParams.get('code') ?? null, JSON.stringify(extra)).toBeNull();
    }
    // Better Auth reads the parameters of a POST from the body: no way around the question either.
    const { page } = await authorize(a.web, clientId);
    expect(page?.pathname).toBe('/login');
    const form = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: SCOPE, state: 's', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: `${process.env.APP_URL}/mcp` });
    for (const [type, body] of [['application/x-www-form-urlencoded', form.toString()], ['application/json', JSON.stringify(Object.fromEntries(form))]] as const) {
      const posted = await a.web.fetch('/api/auth/oauth2/authorize', { method: 'POST', headers: { 'content-type': type }, body });
      expect(posted.status).toBe(405);
      expect(posted.headers.get('location')).toBeNull();
    }
    const forced = await a.web.post('/api/auth/oauth2/continue', { postLogin: true, oauth_query: page!.search.slice(1) });
    expect(((await forced.json()) as { url?: string }).url ?? '').not.toContain('code=');
    // The passkey again, and it goes on.
    await a.web.signIn(a.passkey);
    expect((await authorize(a.web, clientId)).page?.origin).toBe('https://assistent.example');
  });

  it('is refused on an old session, also with a consent page that was still open', async () => {
    const a = await signedIn('Oude sessie');
    const { page } = await authorize(a.web, newClient());
    await age(a.userId, 11);
    const res = await consent(a.web, page!);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'RECENT_SIGN_IN_REQUIRED' });
    expect((await asOwner('select 1 from auth.oauth_consents where user_id = $1', [a.userId])).rowCount).toBe(0);
    // Saying no needs nothing.
    expect((await consent(a.web, page!, { accept: false })).status).toBe(200);
  });

  it('allowed a little later asks for the passkey once more and then finishes', async () => {
    const a = await signedIn('Later toegestaan');
    const { page } = await authorize(a.web, newClient());
    await age(a.userId, 7);
    const res = await consent(a.web, page!);
    expect(res.status).toBe(200);
    const next = new URL(((await res.json()) as { url: string }).url, a.web.origin);
    expect(next.pathname).toBe('/login');
    await a.web.signIn(a.passkey);
    const done = await a.web.fetch(`/api/auth/oauth2/authorize${next.search}`);
    expect(new URL(done.headers.get('location') ?? ((await done.json()) as { url: string }).url).searchParams.get('code')).toBeTruthy();
  });

  it('is for the administration that was on the screen', async () => {
    const a = await signedIn('Getoond');
    const other = await createTenant('Gewisseld');
    await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'owner')`, [other.administrationId, a.userId]);
    const activate = (id: string) => asOwner('update auth.sessions set active_administration_id = $2 where user_id = $1', [a.userId, id]);
    await activate(a.administrationId);
    const { page } = await authorize(a.web, newClient());
    await activate(other.administrationId);
    const res = await consent(a.web, page!, { administration_id: a.administrationId });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'OTHER_ADMINISTRATION' });
    expect((await consent(a.web, page!, { administration_id: other.administrationId })).status).toBe(200);
    expect((await asOwner('select reference_id from auth.oauth_consents where user_id = $1', [a.userId])).rows).toEqual([{ reference_id: other.administrationId }]);
  });
});

describe('unknown clients', () => {
  it('from one visitor do not stop the connections that exist, and are limited', async () => {
    const a = await signedIn('Bestaand');
    const clientId = newClient();
    let refresh = await connect(a.web, clientId);
    setRateLimitsForTests(true);
    fetched.urls = [];
    const stranger = browser();
    for (let i = 0; i < 150; i++) await authorize(stranger, `https://onbekend.example/${i}.json`);
    expect(fetched.urls.length).toBe(LIMITS.clientLookupAddress.max);
    // The document of the client has expired from the cache (max-age=0), so this looks it up again.
    const res = await token({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId });
    expect(res.status, await res.clone().text()).toBe(200);
    refresh = ((await res.json()) as { refresh_token: string }).refresh_token;
    expect(fetched.urls.at(-1)).toBe(clientId);
    // A signed-in user can still connect a new one.
    expect((await authorize(a.web, newClient())).page?.pathname).toBe('/toestemming');
  });

  it('from many addresses do not fill the memory of Better Auth, and have a normal length', async () => {
    const a = await signedIn('Veel adressen');
    const clientId = newClient();
    const refresh = await connect(a.web, clientId);
    const stranger = browser();
    // Each origin takes a place for a minute; by default Better Auth has 1000 and then refuses everybody.
    for (let n = 0; n < 1200; n += 100) await Promise.all(Array.from({ length: 100 }, (_, i) => authorize(stranger, `https://s${n + i}.onbekend.example/c.json`)));
    expect((await token({ grant_type: 'refresh_token', refresh_token: refresh, client_id: clientId })).status).toBe(200);
    expect((await authorize(stranger, `https://onbekend.example/${'x'.repeat(2000)}`)).status).toBe(400);
  });

  it('count against their own address, and all strangers together', async () => {
    setRateLimitsForTests(true);
    for (let i = 0; i < LIMITS.clientLookupUser.max; i++) await allowClientLookup(newClient(), 'iemand');
    await expect(allowClientLookup(newClient(), 'iemand')).rejects.toMatchObject({ statusCode: 429 });
    await expect(allowClientLookup(newClient(), 'ander')).resolves.toBe(true);
    await expect(allowClientLookup(newClient(), null)).resolves.toBe(true);
  });

  it('are removed after an hour when nobody connected them', async () => {
    const a = await signedIn('Opruimen');
    const [connected, unused, fresh, revoked] = [newClient(), newClient(), newClient(), newClient()];
    await connect(a.web, connected);
    await connect(a.web, revoked);
    await authorize(browser(), unused);
    await asOwner(`update auth.oauth_clients set created_at = now() at time zone 'UTC' - interval '2 hours', updated_at = now() at time zone 'UTC' - interval '2 hours' where client_id = any($1)`, [[connected, unused, revoked]]);
    await authorize(browser(), fresh);
    // Disconnected just now: it stays known, or a token it still has would count again.
    await revokeClient({ id: 'x', userId: a.userId, createdAt: new Date() }, { clientId: revoked, administrationId: a.administrationId });
    await removeUnusedClients();
    const left = await asOwner<{ client_id: string }>('select client_id from auth.oauth_clients where client_id = any($1)', [[connected, unused, fresh, revoked]]);
    expect(left.rows.map((r) => r.client_id).sort()).toEqual([connected, fresh, revoked].sort());
  });
});

const pdf = () => new TextEncoder().encode(`%PDF-1.4\n% ${randomUUID()}\n%%EOF`);

describe('links of a disconnected app', () => {
  it('stop working at once', async () => {
    const a = await signedIn('Links');
    const clientId = newClient();
    await connect(a.web, clientId);
    const doc = await uploadPurchaseDocument(a.ctx, { filename: 'bon.pdf', bytes: pdf(), extract: false });
    const upload = () => {
      const url = new URL(signUploadUrl({ userId: a.userId, administrationId: a.administrationId, clientId }).url);
      return browser().fetch(`${url.pathname}${url.search}&filename=bon.pdf`, { method: 'POST', body: `%PDF-1.4 ${randomUUID()}` });
    };
    const get = (edit?: (u: URL) => void) => {
      const url = new URL(signDocumentUrl({ userId: a.userId, administrationId: a.administrationId, documentId: doc.documentId!, clientId }).url);
      edit?.(url);
      return download(new Request(url), { params: Promise.resolve({ id: doc.documentId! }) });
    };
    expect((await upload()).status).toBe(201);
    expect((await get()).status).toBe(200);
    await revokeClient({ id: 'x', userId: a.userId, createdAt: new Date() }, { clientId, administrationId: a.administrationId });
    expect((await upload()).status).toBe(403);
    expect((await get()).status).toBe(403);
    expect((await get((u) => u.searchParams.delete('c'))).status).toBe(403);
  });
});

describe('somebody who may only look', () => {
  it('cannot start work that takes time or money', async () => {
    const { ctx } = await createTenant('Kijker', 'viewer');
    let paid = 0;
    const base = mockExtractor(answer());
    setExtractor({ ...base, extract: async (f) => (paid++, base.extract(f)) } satisfies Extractor);
    const forbidden = { code: 'forbidden' };
    // Refused before the file is looked at: these are no valid files.
    const bytes = new TextEncoder().encode('geen bestand');
    await expect(importBankFile(ctx, { filename: 'x.csv', bytes })).rejects.toMatchObject(forbidden);
    await expect(uploadLedgerFile(ctx, { filename: 'x.xaf', bytes })).rejects.toMatchObject(forbidden);
    await expect(uploadPurchaseDocument(ctx, { filename: 'x.pdf', bytes: pdf() })).rejects.toMatchObject(forbidden);
    await expect(extractPurchaseDocument(ctx, { id: randomUUID() })).rejects.toMatchObject(forbidden);
    // Exporting is looking: every role may, since phase 12.
    await expect(requestExport(ctx, { kind: 'documents_zip' })).resolves.toMatchObject({ exportKind: 'documents_zip' });
    expect(paid).toBe(0);
  });

  it('a receipt that is being read is paid for once', async () => {
    const { ctx } = await createTenant('Eenmaal');
    let paid = 0;
    const base = mockExtractor(answer());
    setExtractor(base);
    const doc = await uploadPurchaseDocument(ctx, { filename: 'bon.pdf', bytes: pdf(), extract: false });
    setExtractor({ ...base, extract: async (f) => { paid++; await new Promise((r) => setTimeout(r, 100)); return base.extract(f); } } satisfies Extractor);
    const results = await Promise.all([1, 2, 3].map(() => extractPurchaseDocument(ctx, { id: doc.id })));
    expect(results.map((r) => r.extraction?.status)).toEqual(['succeeded', 'succeeded', 'succeeded']);
    expect(paid).toBe(1);
  });
});

describe('small ones', () => {
  it('a file name with any characters makes a valid header', () => {
    expect(contentDisposition('inline', 'bon 1.pdf')).toBe('inline; filename="bon 1.pdf"');
    for (const name of ['Schermafbeelding 10.00\u202fAM – kopie.png', 'a"b\\c\r\nx: y.pdf', 'los \ud800 teken.pdf', '😀 (1)\'*.pdf']) {
      const value = contentDisposition('attachment', name);
      expect(new Headers({ 'content-disposition': value }).get('content-disposition')).toBe(value);
      expect(value).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''[\w.%!~-]+$/);
    }
    expect(decodeURIComponent(contentDisposition('inline', 'kopie – 1.png').split("''")[1]!)).toBe('kopie – 1.png');
  });

  it('exports are limited per user, and the image route of Next.js is closed', async () => {
    setRateLimitsForTests(true);
    const { ctx } = await createTenant('Exports');
    const { consume } = await import('../../src/lib/rate-limit');
    for (let i = 0; i < LIMITS.exportUser.max; i++) consume('exportUser', ctx.userId);
    await expect(requestExport(ctx, { kind: 'tables_csv' })).rejects.toMatchObject({ code: 'rate_limited' });
    expect((await fetch(`${server.url}/_next/image?url=/icon.svg&w=64&q=75`)).status).toBe(404);
  });
});
