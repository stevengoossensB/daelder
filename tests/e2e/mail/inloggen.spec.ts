import { expect, test } from '@playwright/test';
import { expectNoSidewaysScroll, newPerson } from '../access';
import { addVirtualAuthenticator, createUserWithAdministration, finishOnboarding, registerAndSignIn } from '../helpers';
import { codeIn } from '../../helpers/mail';
import { CODE_SUBJECT, OTHER_PASSWORD, PASSWORD, address, codeField, enterCode, fillSignIn, mails, openAccess, ownerQuery, pathIn, registerWithPassword, shot, signOut, waitMail } from './helpers';

// PLAN.md fase 18 with mail: a password with a code, and recovery.

test('registering with a password and a code, and back on the same device without a code', async ({ page }) => {
  const user = createUserWithAdministration();
  await page.goto(user.registrationPath);
  await expect(page.getByRole('button', { name: 'Passkey aanmaken' })).toBeVisible();
  await shot(page, 'registreren');
  await page.getByRole('button', { name: 'Toon wachtwoord' }).click();
  await expect(page.getByLabel('Wachtwoord', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByLabel('Wachtwoord', { exact: true }).fill('tekort');
  await page.getByRole('button', { name: 'Verder met wachtwoord' }).click();
  await expect(page.getByTestId('form-error')).toContainText('minstens 12 tekens', { timeout: 20_000 });
  await registerWithPassword(page, user);

  await signOut(page);
  await expect(page.getByRole('button', { name: 'Inloggen met passkey' })).toBeVisible();
  await shot(page, 'login');
  await fillSignIn(page, user.email, OTHER_PASSWORD);
  await expect(page.getByTestId('form-error')).toContainText('klopt niet', { timeout: 20_000 });
  await fillSignIn(page, user.email);
  await expect(page.getByTestId('administration-name')).toHaveText(user.administration, { timeout: 30_000 });
  expect(await mails(user.email, CODE_SUBJECT)).toHaveLength(1);
});

test('a wrong code is refused and a new one works', async ({ page }) => {
  const user = createUserWithAdministration();
  await page.goto(user.registrationPath);
  await page.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Verder met wachtwoord' }).click();
  await expect(codeField(page)).toBeFocused({ timeout: 30_000 });
  await expect(page.getByText(user.email)).toBeVisible();
  await shot(page, 'code');
  const code = codeIn(await waitMail(user.email, CODE_SUBJECT));
  await codeField(page).fill(code === '000000' ? '111111' : '000000');
  await codeField(page).press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Deze code klopt niet' })).toBeVisible({ timeout: 20_000 });
  await expect(codeField(page)).toBeFocused();
  await page.getByRole('button', { name: 'Nieuwe code sturen' }).click();
  await expect(page.getByTestId('form-success')).toContainText('nieuwe code', { timeout: 20_000 });
  await enterCode(page, user.email, { count: 2 });
  await finishOnboarding(page);
  await expect(page.getByTestId('administration-name')).toHaveText(user.administration, { timeout: 30_000 });
});

test('recovering with a new password, after which the link is used up', async ({ page, browser }) => {
  const user = createUserWithAdministration();
  await registerWithPassword(page, user);

  const other = await newPerson(browser);
  await other.goto('/login');
  await other.getByRole('link', { name: 'Lukt inloggen niet?' }).click();
  await expect(other).toHaveURL(/\/herstellen$/, { timeout: 30_000 });
  await shot(other, 'herstellen-vraag');
  // An address without an account gets the same answer.
  await other.getByLabel('E-mailadres').fill(address('e2e-nobody'));
  await other.getByRole('button', { name: 'Stuur de link' }).click();
  const answer = other.getByText('Als er een account is met dit adres');
  await expect(answer).toBeVisible({ timeout: 20_000 });
  await other.reload();
  await other.getByLabel('E-mailadres').fill(user.email);
  await other.getByRole('button', { name: 'Stuur de link' }).click();
  await expect(answer).toBeVisible({ timeout: 20_000 });
  const link = pathIn(await waitMail(user.email, /Weer inloggen/));

  await other.goto(link);
  await expect(other.getByRole('group', { name: 'Ben je een apparaat kwijt?' })).toBeVisible();
  await shot(other, 'herstellen-kies');
  await other.getByLabel('Nieuw wachtwoord').fill(OTHER_PASSWORD);
  await other.getByRole('button', { name: 'Wachtwoord opslaan' }).click();
  await expect(other.getByTestId('form-error')).toContainText('Beantwoord eerst de vraag');
  await other.getByRole('radio', { name: 'Nee, niets kwijt' }).check();
  await other.getByRole('button', { name: 'Wachtwoord opslaan' }).click();
  await enterCode(other, user.email, { count: 2 });
  await expect(other.getByTestId('administration-name')).toHaveText(user.administration, { timeout: 30_000 });

  // Signed out everywhere else.
  await page.reload();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Link ongeldig' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Vraag een nieuwe link' })).toBeVisible();
  await other.context().close();
});

test('recovering with a new passkey after losing a device takes the old one away', async ({ page, browser }) => {
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);

  const other = await newPerson(browser);
  await other.goto('/herstellen');
  await other.getByLabel('E-mailadres').fill(user.email);
  await other.getByRole('button', { name: 'Stuur de link' }).click();
  await other.goto(pathIn(await waitMail(user.email, /Weer inloggen/)));
  await other.getByRole('radio', { name: 'Ja, ik ben een apparaat kwijt' }).check();
  await other.getByRole('button', { name: 'Nieuwe passkey maken' }).click();
  await expect(other).toHaveURL(/\/login/, { timeout: 30_000 });
  await other.getByRole('button', { name: 'Inloggen met passkey' }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(user.administration, { timeout: 30_000 });
  expect(await ownerQuery('select 1 from auth.passkeys p join auth.users u on u.id = p.user_id where u.email = $1', [user.email])).toHaveLength(1);
  await page.reload();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await other.context().close();
});

test('signing in, recovering and Mijn toegang fit on a phone', async ({ page }) => {
  const user = createUserWithAdministration();
  await registerWithPassword(page, user);
  await page.setViewportSize({ width: 375, height: 812 });
  await openAccess(page);
  await expectNoSidewaysScroll(page);
  await shot(page, 'mobiel-toegang');
  await page.context().clearCookies();
  await page.goto('/login');
  await expectNoSidewaysScroll(page);
  await shot(page, 'mobiel-login');
  await fillSignIn(page, user.email);
  await expect(codeField(page)).toBeVisible({ timeout: 30_000 });
  await expectNoSidewaysScroll(page);
  await shot(page, 'mobiel-code');
  await page.goto('/herstellen');
  await expectNoSidewaysScroll(page);
  await page.getByLabel('E-mailadres').fill(user.email);
  await page.getByRole('button', { name: 'Stuur de link' }).click();
  await page.goto(pathIn(await waitMail(user.email, /Weer inloggen/)));
  await expectNoSidewaysScroll(page);
  await shot(page, 'mobiel-herstellen-kies');
});
