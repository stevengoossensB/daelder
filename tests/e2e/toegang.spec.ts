import { randomUUID } from 'node:crypto';
import { type CDPSession, type Page, expect, test } from '@playwright/test';
import { createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// "Mijn toegang": a user's own passkeys, signed-in devices and connected apps.

const AUTHENTICATOR = { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } as const;

/** A virtual authenticator that can be taken away again, to act as a second device. */
async function authenticator(page: Page) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const add = async () => (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: AUTHENTICATOR })).authenticatorId;
  let authenticatorId = await add();
  return {
    /** Swaps it for an empty one: the passkey that exists is refused twice on the same device. */
    async replace() {
      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
      authenticatorId = await add();
    },
    credentials: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
  };
}

async function setUp(page: Page) {
  const user = createUserWithAdministration();
  const device = await authenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);
  return { ...user, device };
}

async function openAccess(page: Page) {
  await page.getByRole('button', { name: /thema en uitloggen/ }).click();
  await page.getByRole('menuitem', { name: 'Mijn toegang' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Mijn toegang' })).toBeVisible({ timeout: 20_000 });
}

async function expectNoSidewaysScroll(page: Page) {
  const width = page.viewportSize()!.width;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

const userIdOf = async (email: string) => (await ownerQuery<{ id: string }>('select id from auth.users where email = $1', [email]))[0]!.id;

test('a second passkey can be added and the first removed, but never the last', async ({ page }) => {
  const { device } = await setUp(page);
  await openAccess(page);
  const rows = page.getByTestId('passkey-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('button', { name: 'Verwijderen' })).toBeDisabled();
  await expect(page.getByText('Voeg eerst een tweede toe')).toBeVisible();

  await device.replace();
  await page.getByRole('button', { name: 'Passkey toevoegen' }).click();
  await page.getByLabel('Naam van de passkey').fill('Telefoon');
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  const added = rows.filter({ hasText: 'Telefoon' });
  await expect(added).toContainText('Toegevoegd op');

  await rows.filter({ hasNotText: 'Telefoon' }).getByRole('button', { name: 'Verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, verwijderen' }).click();
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await expect(rows).toContainText('Telefoon');
  await expect(rows.getByRole('button', { name: 'Verwijderen' })).toBeDisabled();
});

test('signing out another device works at once', async ({ page, browser }) => {
  const { device, administration } = await setUp(page);

  // The same passkey on a second browser, as with a synchronised passkey.
  const other = await (await browser.newContext()).newPage();
  const cdp = await other.context().newCDPSession(other);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: AUTHENTICATOR });
  const [credential] = await device.credentials();
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: credential! });
  await other.goto('/login');
  await other.getByRole('button', { name: /passkey/i }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  await openAccess(page);
  const rows = page.getByTestId('session-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: 'Dit apparaat' })).toHaveCount(1);
  await expect(rows.first()).toContainText('Chrome op Windows');
  await expect(rows.filter({ hasText: 'Dit apparaat' }).getByRole('button', { name: 'Uitloggen' })).toHaveCount(0);

  await rows.filter({ hasNotText: 'Dit apparaat' }).getByRole('button', { name: 'Uitloggen' }).click();
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Alle andere uitloggen' })).toHaveCount(0);
  await other.reload();
  await expect(other).toHaveURL(/\/login/, { timeout: 20_000 });
  await other.context().close();
});

test('changing passkeys after a while asks for the passkey first', async ({ page }) => {
  const { device, email, administration } = await setUp(page);
  const userId = await userIdOf(email);
  const age = () => ownerQuery("update auth.sessions set created_at = created_at - interval '1 hour' where user_id = $1", [userId]);
  const sessionIds = async () => (await ownerQuery<{ id: string }>('select id from auth.sessions where user_id = $1', [userId])).map((s) => s.id);

  // Adding: confirm first, then fill in the name.
  await age();
  await openAccess(page);
  const before = await sessionIds();
  await page.getByRole('button', { name: 'Passkey toevoegen' }).click();
  await expect(page.getByLabel('Naam van de passkey')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bevestig met je passkey' }).click();
  await expect(page.getByLabel('Naam van de passkey')).toBeVisible({ timeout: 20_000 });
  // The new session took over from the old one, in the same administration.
  const after = await sessionIds();
  expect(after).toHaveLength(1);
  expect(after).not.toEqual(before);
  await expect(page.getByTestId('administration-name')).toHaveText(administration);
  await device.replace();
  await page.getByLabel('Naam van de passkey').fill('Laptop');
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  const rows = page.getByTestId('passkey-row');
  await expect(rows).toHaveCount(2, { timeout: 20_000 });

  // Removing, on a page that was loaded in time but has gone stale: the server refuses, and after
  // confirming the removal goes through without asking again.
  await page.reload();
  await age();
  await rows.filter({ hasNotText: 'Laptop' }).getByRole('button', { name: 'Verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, verwijderen' }).click();
  await expect(page.getByTestId('confirm-identity')).toBeVisible({ timeout: 20_000 });
  await expect(rows).toHaveCount(2);
  await page.getByRole('button', { name: 'Bevestig met je passkey' }).click();
  await expect(rows).toHaveCount(1, { timeout: 20_000 });
  await expect(rows).toContainText('Laptop');
});

test('a connected app is listed and can be disconnected, also on a phone', async ({ page }) => {
  const { email, administration } = await setUp(page);
  const userId = await userIdOf(email);
  await openAccess(page);
  await expect(page.getByText('Er zijn geen apps gekoppeld.')).toBeVisible();

  const [membership] = await ownerQuery<{ administration_id: string }>('select administration_id from memberships where user_id = $1', [userId]);
  const clientId = `https://client.example.test/${randomUUID()}/a-very-long-client-metadata-document.json`;
  await ownerQuery('insert into auth.oauth_clients (id, client_id, name, redirect_uris, created_at, updated_at) values ($1, $2, $3, $4, now(), now())', [randomUUID(), clientId, 'Testassistent', ['http://localhost/callback']]);
  await ownerQuery('insert into auth.oauth_consents (id, client_id, user_id, reference_id, scopes, created_at, updated_at) values ($1, $2, $3, $4, $5, now(), now())', [randomUUID(), clientId, userId, membership!.administration_id, ['read', 'write']]);
  await page.reload();
  const row = page.getByTestId('client-row');
  await expect(row).toContainText('Testassistent');
  await expect(row).toContainText(administration);
  await expect(row).toContainText('Lezen en wijzigen');
  await expect(row).toContainText(clientId);
  await expect(row).not.toContainText('Laatst gebruikt');
  await expectNoSidewaysScroll(page);

  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoSidewaysScroll(page);
  await row.getByRole('button', { name: 'Ontkoppelen' }).click();
  await expectNoSidewaysScroll(page);
  await page.getByRole('button', { name: 'Ja, ontkoppelen' }).click();
  await expect(page.getByText('Er zijn geen apps gekoppeld.')).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(row).toHaveCount(0);
  expect(await ownerQuery('select 1 from auth.oauth_consents where user_id = $1', [userId])).toHaveLength(0);
});
