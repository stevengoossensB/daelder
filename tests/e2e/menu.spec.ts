import { expect, test } from './test';
import { ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// The side menu: work counts, collapsing (remembered over a reload), the reports below Rapporten,
// the account menu, and the full-screen menu on a phone.

const YEAR = new Date().getFullYear();

test('the menu shows what is left to do, can be collapsed and signs out', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const menu = page.getByRole('navigation', { name: 'Hoofdmenu' });
  await expect(page.getByTestId('menu-count-bank')).toHaveCount(0);

  // The count follows an import and a booking without a reload.
  const csv = ingCsv('NL61TEST0009999996', [
    { date: `${YEAR}-02-01`, amountCents: -1210, name: 'Iemand', iban: 'NL02TEST0000000055' },
    { date: `${YEAR}-02-02`, amountCents: -999, name: 'Iemand anders', iban: 'NL02TEST0000000056' },
  ]);
  await menu.getByRole('link', { name: 'Bank' }).click();
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('2', { timeout: 20_000 });
  await expect(page.getByTestId('menu-count-bank')).toHaveText('2 te verwerken');
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-counterparty')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('p');
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  await expect(page.getByTestId('menu-count-bank')).toHaveText('1 te verwerken');

  // The reports are listed below Rapporten once it is open.
  await expect(menu.getByRole('link', { name: 'Balans', exact: true })).toHaveCount(0);
  await menu.getByRole('link', { name: 'Rapporten' }).click();
  await menu.getByRole('link', { name: 'Balans', exact: true }).click();
  await expect(page).toHaveURL(/\/rapporten\/balans/);
  await expect(menu.getByRole('link', { name: 'Balans', exact: true })).toHaveAttribute('aria-current', 'page');

  // Collapsed: only the icons, each link keeps its name, and a reload keeps it collapsed.
  await page.locator('[data-slot=sidebar-trigger]').click();
  await expect(page.locator('[data-slot=sidebar][data-state=collapsed]')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('[data-slot=sidebar][data-state=collapsed]')).toHaveCount(1);
  await menu.getByRole('link', { name: 'Contacten' }).click();
  await expect(page).toHaveURL(/\/contacten$/);

  await page.getByRole('button', { name: /thema en uitloggen/ }).click();
  await page.getByRole('menuitemradio', { name: 'Donker' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /thema en uitloggen/ }).click();
  await page.getByRole('menuitem', { name: /Uitloggen/ }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
});

test('on a phone the menu opens over the whole screen and closes after a choice', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu openen' }).click();
  const menu = page.getByRole('navigation', { name: 'Hoofdmenu' });
  await expect(menu).toBeVisible();
  await menu.getByRole('link', { name: 'Verkoop' }).click();
  await expect(page).toHaveURL(/\/verkoop$/);
  await expect(menu).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
