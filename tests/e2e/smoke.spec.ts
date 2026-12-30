import { expect, test } from './test';

test('login page renders', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Inloggen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Inloggen met passkey' })).toBeVisible();
});

test('anonymous visitor of / is sent to /login', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
});

test('registration without a valid token shows an error', async ({ page }) => {
  await page.goto('/registreren#token=ongeldig');
  await expect(page.getByText('Registratielink ongeldig')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Passkey aanmaken' })).toHaveCount(0);
});
