import { expect, test } from './test';
import { tokenInLink } from '../../src/lib/one-time-link';
import { addVirtualAuthenticator, createUserWithAdministration, finishOnboarding, registerAndSignIn, requestedAddresses } from './helpers';

// Full passkey flow with Chromium's virtual WebAuthn authenticator: one-time registration link
// from scripts/create-user, register the passkey, sign in, land in the shell of the only
// administration (chosen automatically). Creates a throwaway user in the development database.
test('register a passkey with the one-time link, sign in and see the administration', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  const addresses = requestedAddresses(page);

  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/);
  // The code of the link is in no address that a proxy could keep (B228).
  expect(addresses.some((a) => a.includes('/generate-register-options'))).toBe(true);
  expect(addresses.join('\n')).not.toContain(tokenInLink(`http://localhost${registrationPath}`));

  // The link is single use.
  const reuse = await page.context().newPage();
  await reuse.goto(registrationPath);
  await expect(reuse.getByText(/ongeldig/i).first()).toBeVisible();
  await reuse.close();

  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await finishOnboarding(page);
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
});

test('a link from before 0.6.3, with the code behind a ?, still works', async ({ page }) => {
  const { registrationPath, administration } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath.replace('#', '?'), administration);
});

test('a link that cannot be opened for a moment can be tried again', async ({ page }) => {
  const { registrationPath } = createUserWithAdministration();
  await page.route('**/registreren', (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
  await page.goto(registrationPath);
  await expect(page.getByRole('heading', { name: 'Openen niet gelukt' })).toBeVisible({ timeout: 20_000 });
  await page.unroute('**/registreren');
  await page.getByRole('button', { name: 'Opnieuw proberen' }).click();
  await expect(page.getByRole('button', { name: 'Passkey aanmaken' })).toBeVisible({ timeout: 20_000 });
});

test('the registration page refuses a second use of the link without signing in', async ({ page }) => {
  const { registrationPath, administration } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const other = await page.context().browser()!.newContext();
  const p2 = await other.newPage();
  await p2.goto(registrationPath);
  await expect(p2.getByText(/ongeldig/i).first()).toBeVisible();
  await other.close();
});
