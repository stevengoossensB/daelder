import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// B101: an old session is not enough to connect an app. The passkey is asked again and connecting goes on by itself.
test('connecting an app on an old session asks for the passkey first and then goes on', async ({ page, baseURL }) => {
  const { administration, email, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const [user] = await ownerQuery<{ id: string }>('select id from auth.users where email = $1', [email]);
  await ownerQuery(`update auth.sessions set created_at = now() - interval '1 day' where user_id = $1`, [user!.id]);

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
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: 'read write offline_access', state: 's', code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256', resource });
  await page.goto(`/api/auth/oauth2/authorize?${query}`);
  await expect(page).toHaveURL(/\/login\?/);
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/toestemming\?/, { timeout: 20_000 });
  await expect(page.getByText(administration).first()).toBeVisible();
  // The browser opens this page anew, so a click can come before the button works. Then nothing is sent.
  await expect(async () => {
    if (!callback) await page.getByRole('button', { name: 'Toestaan' }).click({ timeout: 1000 });
    await expect.poll(() => callback?.searchParams.get('code') ?? null, { timeout: 5000 }).not.toBeNull();
  }).toPass({ timeout: 30_000 });
});
