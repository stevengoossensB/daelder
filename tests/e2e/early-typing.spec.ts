import { type Page, expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// On a slow connection a page can be filled in before its scripts have run. What was typed or chosen by then
// has to count, and not only be visible: the form used to save the old value.

/** Opens `path` with its scripts held back; returns the function that lets them through, until `field` is active. */
async function openWithoutScripts(page: Page, path: string, field = 'form input'): Promise<() => Promise<void>> {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/_next/static/**/*.js*', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(path, { waitUntil: 'commit' });
  return async () => {
    release();
    // React puts its own keys on an element once the page is active.
    await page.waitForFunction((f) => Object.keys(document.querySelector(f) ?? {}).some((k) => k.startsWith('__reactProps')), field);
    await page.unroute('**/_next/static/**/*.js*');
  };
}

test('what is filled in at Instellingen before the page is active is saved', async ({ page }) => {
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  const activate = await openWithoutScripts(page, '/instellingen');
  const early = { Plaats: 'Zwolle', 'Start van de boekhouding': '2025-04-01', Factuurvoettekst: 'Tot ziens' };
  for (const [label, value] of Object.entries(early)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel('Btw-aangifte').selectOption('none');
  await activate();
  // One more field after that: it used to put the others back.
  await page.getByLabel('Telefoon').fill('0101234567');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success')).toBeVisible();

  await page.reload();
  for (const [label, value] of Object.entries(early)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  await expect(page.getByLabel('Telefoon')).toHaveValue('0101234567');
  await expect(page.getByLabel('Btw-aangifte')).toHaveValue('none');
});

test('the legal form and the VAT choice made before the first setup is active are the ones that are saved', async ({ page }) => {
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });

  const activate = await openWithoutScripts(page, '/start');
  await page.getByRole('radio', { name: 'Bv' }).check();
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await activate();
  await expect(page.getByTestId('private-limited-limits')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Bv' })).toBeChecked();
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
  await page.goto('/instellingen');
  await expect(page.getByLabel('Btw-aangifte')).toHaveValue('none');
});

test('a file chosen before the page is active is imported, once', async ({ page }) => {
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  const activate = await openWithoutScripts(page, '/bank', '[data-testid="import-input"]');
  const csv = ingCsv('NL61TEST0009999999', [{ date: '2025-07-01', amountCents: -1250, name: 'Winkel', iban: 'NL91TEST0000000099', description: 'Kantoorspullen' }]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await activate();
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
  await expect(page.getByTestId('import-result')).toHaveCount(1);
});
