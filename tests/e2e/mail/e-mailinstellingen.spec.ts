import { expect, test } from '@playwright/test';
import { FAKE_MICROSOFT_PORT } from '../../../playwright.config';
import { startFakeMicrosoft } from '../../helpers/fake-microsoft';
import { newOwner } from '../access';
import { shot } from './helpers';

// BE68, with a local stand-in for Microsoft: the whole way of the browser. The server puts its mails in a folder.

test('an owner connects Office 365, chooses the sender and the mailbox, and disconnects', async ({ page }) => {
  test.slow();
  const microsoft = await startFakeMicrosoft(FAKE_MICROSOFT_PORT);
  try {
    await newOwner(page);
    await page.goto('/instellingen');
    await page.getByRole('button', { name: 'E-mail', exact: true }).click();
    await expect(page.getByTestId('sender-status')).toContainText('via de server', { timeout: 30_000 });
    await page.waitForLoadState('networkidle');

    // Refused at Microsoft.
    await page.route(/\/oauth2\/v2\.0\/authorize/, (route) => {
      const q = new URL(route.request().url()).searchParams;
      return route.fulfill({ status: 302, headers: { location: `${q.get('redirect_uri')}?error=access_denied&state=${q.get('state')}` } });
    });
    await page.getByRole('button', { name: 'Aanmelden bij Microsoft' }).click();
    await expect(page.getByTestId('form-error')).toContainText('geen toestemming', { timeout: 30_000 });
    await page.unroute(/\/oauth2\/v2\.0\/authorize/);
    await page.waitForLoadState('networkidle');

    await page.getByLabel('Dit account ook gebruiken om inkoopfacturen te lezen').check();
    await page.getByRole('button', { name: 'Aanmelden bij Microsoft' }).click();
    await expect(page.getByTestId('form-success')).toContainText('Office 365 is gekoppeld', { timeout: 30_000 });
    // Without the code in the address.
    expect(new URL(page.url()).search).toBe('?microsoft=gelukt');
    await expect(page.getByTestId('mail-account')).toContainText('eva@example.test');
    expect(await page.content()).not.toMatch(/access-[0-9a-f]{8}|refresh-[0-9a-f]{8}/);
    await page.waitForLoadState('networkidle');

    const sender = page.getByTestId('sender-form');
    await sender.getByLabel('Versturen via').selectOption({ label: 'eva@example.test (Office 365)' });
    await sender.getByLabel('Afzenderadres').fill('facturen@example.test');
    await sender.getByRole('button', { name: /^Testmail naar/ }).click();
    await expect(sender.getByTestId('form-success')).toContainText('Testmail verstuurd', { timeout: 30_000 });
    await sender.getByRole('button', { name: 'Afzender opslaan' }).click();
    await expect(page.getByTestId('sender-status')).toHaveText('Facturen gaan nu weg vanaf facturen@example.test.');

    const mailbox = page.getByTestId('mailbox-form');
    await mailbox.getByLabel('Account').selectOption({ label: 'eva@example.test (Office 365)' });
    await mailbox.getByRole('button', { name: 'Verbinding testen en mappen ophalen' }).click();
    await expect(mailbox.getByTestId('form-success')).toContainText('3 mappen', { timeout: 30_000 });
    await mailbox.getByLabel('Map met facturen').selectOption({ label: 'Postvak IN / Facturen' });
    await mailbox.getByLabel('Map voor verwerkte mails').selectOption({ label: 'Verwerkt' });
    await mailbox.getByRole('button', { name: 'Mailbox opslaan' }).click();
    await expect(mailbox.getByTestId('form-success')).toHaveText('Mailbox opgeslagen.');
    await shot(page, 'e-mailinstellingen');

    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(sender.getByLabel('Afzenderadres')).toHaveValue('facturen@example.test');
    await expect(mailbox.getByLabel('Map met facturen')).toHaveValue('inbox/facturen=');

    await page.getByRole('button', { name: 'Ontkoppelen' }).click();
    await expect(page.getByTestId('sender-status')).toContainText('via de server');
    await expect(page.getByTestId('mail-account')).toHaveCount(0);
  } finally {
    await microsoft.close();
  }
});
