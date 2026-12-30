import { expect, test } from '../test';
import { ageSessions, fillInvitation, invitedPerson, newOwner, newPerson } from '../access';
import { tokenInLink } from '../../../src/lib/one-time-link';
import { createUserWithAdministration, requestedAddresses } from '../helpers';
import { PASSWORD, codeField, enterCode, mails, pathIn, registerWithPassword, shot, waitMail } from './helpers';

const SUBJECT = /Uitnodiging voor/;

test('an invitation is mailed, never shown, can be sent again three times a day and is accepted with a password', async ({ page, browser }) => {
  const { administration } = await newOwner(page);
  const person = invitedPerson('Bo');
  await page.goto('/instellingen/personen');
  await expect(page.getByText('Gebruik een persoonlijk adres.')).toBeVisible({ timeout: 30_000 });
  await fillInvitation(page, person);
  const check = page.getByTestId('confirm-invite');
  await expect(check).toContainText(person.email);
  await shot(page, 'personen-controle');
  expect(await mails(person.email, SUBJECT)).toHaveLength(0);
  await check.getByRole('button', { name: 'Aanpassen' }).click();
  await expect(check).toHaveCount(0);
  await page.getByRole('button', { name: 'Uitnodigen', exact: true }).click();
  await check.getByRole('button', { name: 'Ja, versturen' }).click();
  await expect(page.getByTestId('invite-result')).toContainText(`gemaild naar ${person.email}`, { timeout: 20_000 });
  await expect(page.getByLabel('Uitnodigingslink')).toHaveCount(0);
  const first = pathIn(await waitMail(person.email, SUBJECT));
  expect(await page.content()).not.toContain(tokenInLink(`http://localhost${first}`));

  const row = page.getByTestId('invitation-row');
  const resend = row.getByRole('button', { name: 'Opnieuw versturen' });
  for (const count of [2, 3]) {
    await resend.click();
    await waitMail(person.email, SUBJECT, count);
    await expect(page.getByTestId('resend-result')).toContainText('De oude link werkt niet meer', { timeout: 20_000 });
    await expect(resend).toBeEnabled();
  }
  await shot(page, 'personen-opnieuw');
  await resend.click();
  await expect(page.getByTestId('form-error')).toBeVisible({ timeout: 20_000 });
  await shot(page, 'personen-limiet');
  expect(await mails(person.email, SUBJECT)).toHaveLength(3);

  const guest = await newPerson(browser);
  const addresses = requestedAddresses(guest);
  await guest.goto(first);
  await expect(guest.getByRole('heading', { name: 'Uitnodiging ongeldig' })).toBeVisible({ timeout: 30_000 });
  const third = pathIn(await waitMail(person.email, SUBJECT, 3));
  await guest.goto(third);
  await expect(guest.getByRole('button', { name: 'Passkey aanmaken' })).toBeVisible();
  await shot(guest, 'uitnodiging');
  await guest.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await guest.getByRole('button', { name: 'Verder met wachtwoord' }).click();
  await enterCode(guest, person.email);
  await expect(guest.getByTestId('administration-name')).toHaveText(administration, { timeout: 30_000 });
  expect(addresses.join('\n')).not.toContain(tokenInLink(`http://localhost${third}`));
  await guest.context().close();
});

test('somebody who has an account already signs in with a password and accepts, also from an old sign-in', async ({ page, browser }) => {
  const { administration } = await newOwner(page);
  const guest = await newPerson(browser);
  const known = createUserWithAdministration();
  await registerWithPassword(guest, known, { trust: false });
  const invite = async () => {
    await page.goto('/instellingen/personen');
    await fillInvitation(page, { name: 'Bo', email: known.email });
    await page.getByTestId('confirm-invite').getByRole('button', { name: 'Ja, versturen' }).click();
    await expect(page.getByTestId('invite-result')).toBeVisible({ timeout: 20_000 });
  };
  await invite();
  const link = pathIn(await waitMail(known.email, SUBJECT));

  // Signed in long ago: the link asks who this is, with a code because the device is not remembered.
  await ageSessions(known.email);
  await guest.goto(link);
  await guest.getByRole('button', { name: 'Uitnodiging accepteren' }).click();
  await expect(guest.getByText('Bevestig eerst dat jij het bent.')).toBeVisible({ timeout: 30_000 });
  await guest.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await guest.getByRole('button', { name: 'Bevestigen met wachtwoord' }).click();
  // Leaving in this step means signing in again.
  await expect(codeField(guest)).toBeFocused({ timeout: 30_000 });
  await guest.getByRole('button', { name: 'Annuleren' }).click();
  await expect(guest).toHaveURL(/\/login/, { timeout: 30_000 });

  // Signed out: the password on the link itself, and then accept.
  await guest.goto(link);
  await expect(guest.getByRole('button', { name: 'Passkey aanmaken' })).toHaveCount(0);
  await guest.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await guest.getByRole('button', { name: 'Inloggen met wachtwoord' }).click();
  await enterCode(guest, known.email, { count: 3 });
  await guest.getByRole('button', { name: 'Uitnodiging accepteren' }).click({ timeout: 30_000 });
  await expect(guest.getByTestId('administration-name')).toHaveText(administration, { timeout: 30_000 });
  await guest.context().close();
});
