import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// The app itself in French and English (BE86): the choice before and after signing in, the notation of
// amounts, a message of a service, and what a user typed staying as it is.

test('the app in French and English, and back to Dutch', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Français' }).click();
  await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Nederlands' }).click();
  await expect(page.getByRole('heading', { name: 'Inloggen' })).toBeVisible({ timeout: 20_000 });

  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  await page.goto('/contacten/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Bedrijfsnaam').fill('Opslaan BV');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 20_000 });

  await page.getByRole('button', { name: /administratie, thema en uitloggen/ }).click();
  await page.getByRole('menuitemradio', { name: 'English' }).click();
  await expect(page.getByRole('link', { name: 'Purchases' })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle('Contacts | Daelder');
  // The name of a contact is no text of the app, however much it looks like one.
  await expect(page.getByText('Opslaan BV')).toBeVisible();

  await page.goto('/instellingen');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('IBAN', { exact: true }).fill('NL00TEST0000000000');
  await page.getByRole('button', { name: 'Save company details' }).click();
  await expect(page.getByTestId('form-error').first()).toContainText('This IBAN is not right.');

  await page.goto('/rapporten/winst-verlies');
  await expect(page.getByRole('heading', { name: /^Profit and loss/ })).toBeVisible();
  await expect(page.getByText('0.00').first()).toBeVisible();
  expect(errors).toEqual([]);
});
