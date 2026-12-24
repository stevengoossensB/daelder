import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

test('a new owner goes through the first setup once', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });

  // Step 1: the other legal forms are listed, but cannot be chosen.
  const heading = page.getByRole('heading', { level: 1 });
  await expect(page.getByText('Stap 1 van 3')).toBeVisible();
  await expect(heading).toHaveText('Wat voor bedrijf heb je?');
  await expect(page.getByRole('radio', { name: 'Eenmanszaak' })).toBeChecked();
  for (const name of ['Vof of maatschap', 'Bv', 'Stichting of vereniging']) {
    const radio = page.getByRole('radio', { name: `${name} Komt later` });
    await expect(radio).toBeVisible();
    await expect(radio).toBeDisabled();
  }
  await page.getByRole('radio', { name: 'Eenmanszaak' }).press('Enter');

  // Step 2: an invalid KVK number is refused.
  await expect(page.getByText('Stap 2 van 3')).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(page.getByLabel('Naam', { exact: true })).toHaveValue(administration);
  await page.getByLabel('ondernemingsnummer').fill('1234');
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Een ondernemingsnummer bestaat uit 8 cijfers.');
  await expect(page.getByText('Stap 2 van 3')).toBeVisible();

  const values = {
    'ondernemingsnummer': '12345678',
    'Btw-nummer': 'NL123456789B01',
    Adres: 'Teststraat 1',
    Postcode: '1234 AB',
    Plaats: 'Utrecht',
    IBAN: 'NL91ABNA0417164300',
    'E-mailadres': 'info@example.test',
  };
  for (const [label, value] of Object.entries(values)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel('E-mailadres').press('Enter');

  // Step 3, and back twice: everything typed is still there.
  await expect(heading).toHaveText('Vanaf wanneer houd je je boekhouding bij?');
  const date = page.getByLabel('Startdatum');
  await expect(date).toHaveValue(/^\d{4}-01-01$/);
  await date.fill('2025-07-01');
  await page.getByRole('button', { name: 'Terug' }).click();
  for (const [label, value] of Object.entries(values)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  await page.getByRole('button', { name: 'Terug' }).click();
  await expect(page.getByRole('radio', { name: 'Eenmanszaak' })).toBeChecked();
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(date).toHaveValue('2025-07-01');
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  await page.goto('/instellingen');
  for (const [label, value] of Object.entries(values)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  // The start date can still be corrected there.
  const start = page.getByLabel('Start van de boekhouding');
  await expect(start).toHaveValue('2025-07-01');
  await start.fill('2025-04-01');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success')).toBeVisible();
  await page.reload();
  await expect(start).toHaveValue('2025-04-01');

  await page.goto('/start');
  await expect(page).toHaveURL(/\/$/);
  await page.reload();
  await expect(page.getByTestId('administration-name')).toHaveText(administration);
  await expect(page).toHaveURL(/\/$/);
});

test('the setup asks for a missing company name and can continue to the import of an old bookkeeping', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration({ named: false });
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Verder' }).click();
  // Without a name from the script the owner has to enter one here.
  await expect(page.getByLabel('Naam', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Vul een naam in.');
  await page.getByLabel('Naam', { exact: true }).fill(administration);
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Opslaan en oude boekhouding importeren' }).click();
  await expect(page).toHaveURL(/\/instellingen\/import$/, { timeout: 20_000 });
  await expect(page.getByTestId('administration-name')).toHaveText(administration);
});
