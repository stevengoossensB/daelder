import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createUserWithAdministration } from '../helpers';
import { codeField, enterCode, fillSignIn, ownerQuery, registerWithPassword, shot, signOut } from './helpers';

test('an app is connected after signing in with password and code', async ({ page, request, baseURL }) => {
  const user = createUserWithAdministration();
  // Not remembered, so connecting asks for a code too.
  await registerWithPassword(page, user, { trust: false });
  await signOut(page);

  const clientId = `e2e-client-${randomUUID()}`;
  const redirect = 'http://127.0.0.1:45999/callback';
  const resource = `${baseURL}/mcp`;
  await ownerQuery(
    `insert into auth.oauth_clients (id, client_id, name, redirect_uris, token_endpoint_auth_method, grant_types, response_types, require_pkce, scopes, created_at, updated_at)
     values ($1, $2, 'E2E connector', array[$3], 'none', array['authorization_code', 'refresh_token'], array['code'], true, array['read', 'write', 'offline_access'], now(), now())`,
    [randomUUID(), clientId, redirect],
  );
  await ownerQuery(`insert into auth.oauth_resources (id, identifier, name, created_at, updated_at) values ($1, $2, $2, now(), now()) on conflict (identifier) do nothing`, [randomUUID(), resource]);
  await ownerQuery(`insert into auth.oauth_client_resources (id, client_id, resource_id, created_at) values ($1, $2, $3, now())`, [randomUUID(), clientId, resource]);

  let callback: URL | undefined;
  await page.route(/127\.0\.0\.1:45999/, async (route) => {
    callback = new URL(route.request().url());
    await route.fulfill({ status: 200, body: 'ok' });
  });
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: 'read write offline_access', state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource });
  await page.goto(`/api/auth/oauth2/authorize?${query}`);
  await expect(page).toHaveURL(/\/login\?/);
  await fillSignIn(page, user.email);
  await expect(codeField(page)).toBeVisible({ timeout: 30_000 });
  await enterCode(page, user.email, { count: 2 });
  await expect(page).toHaveURL(/\/toestemming\?/, { timeout: 30_000 });
  await expect(page.getByText(user.administration).first()).toBeVisible();
  await shot(page, 'toestemming');
  // The browser opens this page anew, so a click can come before the button works.
  await expect(async () => {
    if (!callback) await page.getByRole('button', { name: 'Toestaan' }).click({ timeout: 1000 });
    await expect.poll(() => callback?.searchParams.get('code') ?? null, { timeout: 5000 }).not.toBeNull();
  }).toPass({ timeout: 30_000 });
  const token = await request.post('/api/auth/oauth2/token', {
    form: { grant_type: 'authorization_code', code: callback!.searchParams.get('code')!, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource },
  });
  expect(token.status(), await token.text()).toBe(200);
});
