import { expect, test } from '@playwright/test';
import { ageSessions } from '../access';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from '../helpers';
import { OTHER_PASSWORD, PASSWORD, codeField, enterCode, openAccess, shot } from './helpers';

test('a password is set, changed and removed, confirming with password and code on an old sign-in', async ({ page }) => {
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);
  await openAccess(page);
  const passkey = page.getByTestId('passkey-row');
  await expect(passkey.getByRole('button', { name: 'Verwijderen' })).toBeDisabled();
  await expect(page.getByText('Je hebt geen wachtwoord.')).toBeVisible();

  await page.getByRole('button', { name: 'Wachtwoord instellen' }).click();
  await page.getByLabel('Nieuw wachtwoord').fill(PASSWORD);
  await page.getByRole('button', { name: 'Wachtwoord opslaan' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Wachtwoord ingesteld.', { timeout: 20_000 });
  // With a password the only passkey may go.
  await expect(passkey.getByRole('button', { name: 'Verwijderen' })).toBeEnabled();
  await shot(page, 'toegang');

  // Changing on an old sign-in: confirm with the password, which asks for a code on this device.
  await ageSessions(user.email);
  await page.getByRole('button', { name: 'Wachtwoord wijzigen' }).click();
  await expect(page.getByText('op je andere apparaten uitgelogd')).toBeVisible();
  await page.getByLabel('Nieuw wachtwoord').fill(OTHER_PASSWORD);
  await page.getByRole('button', { name: 'Wachtwoord opslaan' }).click();
  const box = page.getByTestId('confirm-identity');
  await expect(box.getByRole('button', { name: 'Bevestig met je passkey' })).toBeVisible({ timeout: 20_000 });
  await box.getByRole('button', { name: 'Bevestig met je wachtwoord' }).click();
  await box.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await box.getByRole('button', { name: 'Bevestigen met wachtwoord' }).click();
  await expect(codeField(page)).toBeVisible({ timeout: 20_000 });
  await shot(page, 'bevestigen-code');
  await enterCode(page, user.email);
  await expect(page.getByTestId('form-success')).toHaveText('Wachtwoord gewijzigd.', { timeout: 30_000 });
  await expect(box).toHaveCount(0);
  await expect(page.getByTestId('session-row')).toHaveCount(1);

  await page.getByRole('button', { name: 'Wachtwoord verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, wachtwoord verwijderen' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Wachtwoord verwijderd.', { timeout: 20_000 });
  await expect(page.getByText('Je hebt geen wachtwoord.')).toBeVisible();

  // Without a passkey the password stays.
  await page.getByRole('button', { name: 'Wachtwoord instellen' }).click();
  await page.getByLabel('Nieuw wachtwoord').fill(PASSWORD);
  await page.getByRole('button', { name: 'Wachtwoord opslaan' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Wachtwoord ingesteld.', { timeout: 20_000 });
  await passkey.getByRole('button', { name: 'Verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, verwijderen' }).click();
  await expect(passkey).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Wachtwoord verwijderen' })).toBeDisabled();
  await expect(page.getByText('Voeg er eerst een toe')).toBeVisible();
});

test('giving up in the code step of confirming goes to the sign-in page', async ({ page }) => {
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);
  await openAccess(page);
  await page.getByRole('button', { name: 'Wachtwoord instellen' }).click();
  await page.getByLabel('Nieuw wachtwoord').fill(PASSWORD);
  await page.getByRole('button', { name: 'Wachtwoord opslaan' }).click();
  await expect(page.getByTestId('form-success')).toBeVisible({ timeout: 20_000 });
  await ageSessions(user.email);
  await page.reload();
  await page.getByRole('button', { name: 'Passkey toevoegen' }).click();
  const box = page.getByTestId('confirm-identity');
  await box.getByRole('button', { name: 'Bevestig met je wachtwoord' }).click();
  await box.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await box.getByRole('button', { name: 'Bevestigen met wachtwoord' }).click();
  await expect(codeField(page)).toBeVisible({ timeout: 20_000 });
  await box.getByRole('button', { name: 'Annuleren' }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Inloggen met passkey' })).toBeVisible();
});
