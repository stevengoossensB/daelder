import { expect, test } from '@playwright/test';
import { fillInvitation, invitedPerson, newOwner, shownLink } from './access';

// This server has no mail (playwright.config.ts): only passkeys, and the owner passes on invitations.
test('without mail there is no password, no recovery and the owner sees the invitation link', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Inloggen met passkey' })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Lukt inloggen niet?' })).toHaveCount(0);
  await expect(page.getByText('Vraag een registratielink aan de beheerder.')).toBeVisible();
  expect((await page.goto('/herstellen'))!.status()).toBe(404);

  await newOwner(page);
  await page.goto('/toegang');
  await expect(page.getByRole('heading', { level: 2, name: 'Passkeys' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Wachtwoord' })).toHaveCount(0);
  await page.goto('/instellingen/personen');
  await fillInvitation(page, invitedPerson('Bo'));
  await expect(page.getByTestId('confirm-invite')).toHaveCount(0);
  expect(await shownLink(page)).toMatch(/^\/uitnodiging\?token=/);
});
