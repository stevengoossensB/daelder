import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// What the consent screen shows. An https client_id is a metadata document that Better Auth fetches at
// authorize, which fails for an invented host: these tests open /toestemming with made-up parameters and
// answer the consent request themselves.
const REDIRECT = 'http://127.0.0.1:45999/callback';

async function registerClient(clientId: string, redirect: string): Promise<void> {
  await ownerQuery(
    `insert into auth.oauth_clients (id, client_id, name, redirect_uris, token_endpoint_auth_method, grant_types, response_types, require_pkce, scopes, created_at, updated_at)
     values ($1, $2, 'Claude', array[$3], 'none', array['authorization_code', 'refresh_token'], array['code'], true, array['read', 'write', 'offline_access'], now(), now())`,
    [randomUUID(), clientId, redirect],
  );
}

function consentUrl(clientId: string, redirect: string, scope: string): string {
  return `/toestemming?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, scope, sig: 'x' })}`;
}

async function signIn(page: Page) {
  const { administration, registrationPath } = createUserWithAdministration();
  const [adm] = await ownerQuery<{ id: string }>('select id from administrations where name = $1', [administration]);
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  return { administration, administrationId: adm!.id };
}

test('the consent screen shows who asks, where you go and sends the shown administration', async ({ page }) => {
  const clientId = `https://kwaadaardig.example/${randomUUID()}.json`;
  await registerClient(clientId, REDIRECT);
  const { administration, administrationId } = await signIn(page);

  let body: Record<string, unknown> | undefined;
  let code = 'RECENT_SIGN_IN_REQUIRED';
  await page.route('**/api/auth/oauth2/consent', async (route) => {
    body = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: code === 'RECENT_SIGN_IN_REQUIRED' ? 403 : 409, json: { code, message: 'no' } });
  });

  await page.goto(consentUrl(clientId, REDIRECT, 'read offline_access'));
  await expect(page.getByRole('heading', { level: 1, name: 'Claude wil toegang' })).toBeVisible();
  await expect(page.getByText('kwaadaardig.example', { exact: true })).toBeVisible();
  await expect(page.getByText('De naam hierboven heeft de app zelf gekozen.')).toBeVisible();
  await expect(page.getByText('Een programma op deze computer (127.0.0.1:45999)')).toBeVisible();
  await expect(page.getByText('Sta dit alleen toe als je zojuist zelf vanuit die app bent gaan koppelen.')).toBeVisible();
  await expect(page.getByText(administration)).toBeVisible();
  await expect(page.getByText('De app houdt toegang totdat je haar ontkoppelt onder Mijn toegang.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Mijn toegang' })).toHaveAttribute('href', '/toegang');

  const allow = page.getByRole('button', { name: 'Toestaan' });
  await expect(allow).toBeEnabled();
  await expect(allow).not.toBeFocused();
  await expect(page.getByRole('button', { name: 'Weigeren' })).not.toBeFocused();

  await allow.click();
  await expect(page.getByText('Het duurde te lang. Begin opnieuw met koppelen vanuit de app.')).toBeVisible();
  expect(body).toMatchObject({ accept: true, administration_id: administrationId });

  code = 'OTHER_ADMINISTRATION';
  await allow.click();
  await expect(page.getByText('Er is intussen een andere administratie gekozen. Herlaad de pagina.')).toBeVisible();
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: 'Pagina herladen' }).click();
  await reloaded;
});

test('the consent screen names a web address or a custom scheme as destination', async ({ page }) => {
  const clientId = `https://kwaadaardig.example/${randomUUID()}.json`;
  await registerClient(clientId, 'https://elders.example/callback');
  await signIn(page);

  await page.goto(consentUrl(clientId, 'https://elders.example/callback', 'read'));
  await expect(page.getByText('kwaadaardig.example', { exact: true })).toBeVisible();
  await expect(page.getByText('elders.example', { exact: true })).toBeVisible();
  await expect(page.getByText('Je kunt de toegang later intrekken.')).toBeVisible();

  await page.goto(consentUrl(clientId, 'cursor://anysphere/callback', 'read'));
  await expect(page.getByText('Een programma op dit apparaat (schema cursor:)')).toBeVisible();
});
