import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type APIRequestContext, type Page, expect, test } from './test';
import { decodeJwt } from 'jose';
import { addVirtualAuthenticator, createUserWithAdministration, finishOnboarding, ownerQuery, registerAndSignIn } from './helpers';

// The real OAuth 2.1 flow of the MCP connector: passkey login, administration bound at consent,
// token from /oauth2/token, MCP call with that token, and no new token once the membership is gone.
const REDIRECT = 'http://127.0.0.1:45999/callback';

async function registerClient(baseURL: string): Promise<string> {
  const clientId = `e2e-client-${randomUUID()}`;
  await ownerQuery(
    `insert into auth.oauth_clients (id, client_id, name, redirect_uris, token_endpoint_auth_method, grant_types, response_types, require_pkce, scopes, created_at, updated_at)
     values ($1, $2, 'E2E connector', array[$3], 'none', array['authorization_code', 'refresh_token'], array['code'], true, array['read', 'write', 'offline_access'], now(), now())`,
    [randomUUID(), clientId, REDIRECT],
  );
  // Better Auth creates the resource row lazily; make sure it exists without overwriting it.
  await ownerQuery(
    `insert into auth.oauth_resources (id, identifier, name, created_at, updated_at) values ($1, $2, $2, now(), now()) on conflict (identifier) do nothing`,
    [randomUUID(), `${baseURL}/mcp`],
  );
  await ownerQuery(`insert into auth.oauth_client_resources (id, client_id, resource_id, created_at) values ($1, $2, $3, now())`, [randomUUID(), clientId, `${baseURL}/mcp`]);
  return clientId;
}

/** Authorize (consent in the UI) and exchange the code; returns the access token claims. */
async function authorizeAndExchange(page: Page, request: APIRequestContext, baseURL: string, clientId: string, consentText: string) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const resource = `${baseURL}/mcp`;
  let callback: URL | undefined;
  await page.route(/127\.0\.0\.1:45999/, async (route) => {
    callback = new URL(route.request().url());
    await route.fulfill({ status: 200, body: 'ok' });
  });
  const authorize = new URL('/api/auth/oauth2/authorize', baseURL);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: 'read', state: 's', code_challenge: challenge, code_challenge_method: 'S256', resource })) {
    authorize.searchParams.set(k, v);
  }
  await page.goto(authorize.toString());
  await expect(page).toHaveURL(/\/toestemming/);
  await expect(page.getByText(consentText).first()).toBeVisible();
  await page.getByRole('button', { name: /toestaan/i }).click();
  await expect.poll(() => callback?.searchParams.get('code') ?? null, { timeout: 15_000 }).not.toBeNull();
  const tokenRes = await request.post('/api/auth/oauth2/token', {
    form: { grant_type: 'authorization_code', code: callback!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource },
  });
  expect(tokenRes.status(), await tokenRes.text()).toBe(200);
  return decodeJwt(((await tokenRes.json()) as { access_token: string }).access_token);
}

test('with two administrations the token is bound to the chosen one, not the first', async ({ page, request, baseURL }) => {
  const { administration, email, registrationPath } = createUserWithAdministration();
  const [user] = await ownerQuery<{ id: string }>('select id from auth.users where email = $1', [email]);
  const second = `${administration} tweede`;
  const [adm2] = await ownerQuery<{ id: string }>('insert into administrations (name) values ($1) returning id', [second]);
  await ownerQuery(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'owner')`, [adm2!.id, user!.id]);
  const clientId = await registerClient(baseURL!);

  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/administratie-kiezen/, { timeout: 20_000 });
  await page.getByRole('button', { name: new RegExp(second) }).click();
  await finishOnboarding(page);
  await expect(page.getByTestId('administration-name')).toHaveText(second, { timeout: 20_000 });

  const claims = await authorizeAndExchange(page, request, baseURL!, clientId, second);
  expect(claims.administration_id).toBe(adm2!.id);
});

test('an MCP token from the real OAuth flow carries the administration and stops with the membership', async ({ page, request, baseURL }) => {
  const { administration, email, registrationPath } = createUserWithAdministration();
  const [adm] = await ownerQuery<{ id: string }>('select id from administrations where name = $1', [administration]);
  const [user] = await ownerQuery<{ id: string }>('select id from auth.users where email = $1', [email]);
  const clientId = await registerClient(baseURL!);

  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const resource = `${baseURL}/mcp`;
  let callback: URL | undefined;
  await page.route(/127\.0\.0\.1:45999/, async (route) => {
    callback = new URL(route.request().url());
    await route.fulfill({ status: 200, body: 'ok' });
  });
  const authorize = new URL('/api/auth/oauth2/authorize', baseURL);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, scope: 'read write offline_access', state: 'xyz', code_challenge: challenge, code_challenge_method: 'S256', resource })) {
    authorize.searchParams.set(k, v);
  }
  await page.goto(authorize.toString());
  expect(callback?.searchParams.get('error_description') ?? callback?.searchParams.get('error') ?? null, 'authorize answered the client directly').toBeNull();
  await expect(page).toHaveURL(/\/toestemming/);
  await expect(page.getByText(administration).first()).toBeVisible();
  await page.getByRole('button', { name: /toestaan/i }).click();
  await expect.poll(() => callback?.searchParams.get('code') ?? null, { timeout: 15_000 }).not.toBeNull();
  expect(callback!.searchParams.get('state')).toBe('xyz');

  // The MCP client has no browser cookies: use a separate request context.
  const tokenRes = await request.post('/api/auth/oauth2/token', {
    form: { grant_type: 'authorization_code', code: callback!.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource },
  });
  expect(tokenRes.status(), await tokenRes.text()).toBe(200);
  const tokens = (await tokenRes.json()) as { access_token: string; refresh_token?: string };
  const claims = decodeJwt(tokens.access_token);
  expect(claims).toMatchObject({ sub: user!.id, administration_id: adm!.id, aud: resource, azp: clientId });
  expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBeLessThanOrEqual(600);

  const call = await request.post('/mcp', {
    headers: { authorization: `Bearer ${tokens.access_token}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_administration', arguments: {} } },
  });
  expect(call.status()).toBe(200);
  expect(await call.text()).toContain(administration);

  // A session JWT from the jwt() plugin is signed with the same key but is no MCP token.
  const sessionJwt = (await (await page.request.get('/api/auth/token')).json()) as { token?: string };
  expect(sessionJwt.token).toBeTruthy();
  {
    const misuse = await request.post('/mcp', {
      headers: { authorization: `Bearer ${sessionJwt.token}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
      data: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    });
    expect(misuse.status()).toBe(401);
  }

  // Without membership no new access token is issued.
  expect(tokens.refresh_token).toBeTruthy();
  await ownerQuery('delete from memberships where user_id = $1', [user!.id]);
  const refresh = await request.post('/api/auth/oauth2/token', {
    form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: clientId, resource },
  });
  expect(refresh.status()).toBeGreaterThanOrEqual(400);
  expect(refresh.status()).toBeLessThan(500);
});
