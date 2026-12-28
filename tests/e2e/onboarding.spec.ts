import { type Page, expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

const YEAR = new Date().getFullYear();
const NAME = 'Naam van je bedrijf of organisatie';

async function openSetup(page: Page, options?: { named: boolean }) {
  const user = createUserWithAdministration(options);
  await addVirtualAuthenticator(page);
  await page.goto(user.registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  return user;
}

test('a new owner goes through the first setup once, on one screen', async ({ page }) => {
  const { administration } = await openSetup(page);
  const primary = page.getByRole('button', { name: 'Naar mijn boekhouding' });
  const secondary = page.getByRole('button', { name: 'Opslaan en oude boekhouding importeren' });

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bijna klaar');
  await expect(page.getByLabel(NAME)).toHaveValue(administration);
  await expect(page.getByRole('radio', { name: 'Eenmanszaak' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Ja, per kwartaal' })).toBeChecked();
  for (const label of ['KVK-nummer', 'Btw-id', 'Adres', 'IBAN', 'E-mailadres', 'Startdatum']) await expect(page.getByLabel(label)).toHaveCount(0);
  await expect(page.getByText(/KOR\)|wordt niet ondersteund/)).toHaveCount(0);

  // What cannot be used yet says so only when somebody picks it.
  const note = page.getByTestId('vat-refused');
  await expect(note).toHaveCount(0);
  await page.getByRole('radio', { name: 'Ja, per maand of per jaar' }).check();
  await expect(note).toContainText('alleen per kwartaal');
  await expect(primary).toBeDisabled();
  await expect(secondary).toBeDisabled();
  await page.getByRole('radio', { name: 'Ik gebruik de KOR' }).check();
  await expect(note).toContainText('kleineondernemersregeling');
  await expect(primary).toBeDisabled();
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await expect(note).toHaveCount(0);
  await expect(page.getByText('Deze keuze ligt vast na de eerste boeking.', { exact: false })).toBeVisible();
  await page.getByRole('radio', { name: 'Ja, per kwartaal' }).check();
  await expect(primary).toBeEnabled();

  // The start date is a line until somebody wants another one.
  await expect(page.getByText(`Je boekhouding begint op 1 januari ${YEAR}.`)).toBeVisible();
  await page.getByRole('button', { name: 'Wijzig' }).click();
  const date = page.getByLabel('Startdatum');
  await expect(date).toBeFocused();
  await expect(date).toHaveValue(`${YEAR}-01-01`);
  await date.fill('2025-07-01');
  await primary.click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  // The first invoice asks for the company details.
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);

  const details = page.getByTestId('seller-details');
  await expect(details.getByRole('heading', { name: 'Jouw gegevens op de factuur' })).toBeVisible();
  // A line that is not saved yet stays while the details are saved.
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('KVK-nummer').fill('1234');
  await page.getByRole('button', { name: 'Gegevens opslaan' }).click();
  await expect(details.getByTestId('form-error')).toContainText('Een KVK-nummer bestaat uit 8 cijfers.');

  const values = {
    'KVK-nummer': '12345678',
    'Btw-id': 'NL123456789B01',
    Adres: 'Teststraat 1',
    Postcode: '1234 AB',
    Plaats: 'Utrecht',
    IBAN: 'NL91ABNA0417164300',
    'E-mailadres': 'info@example.test',
  };
  // Half filled in: saved, and still asked. Enter saves too.
  await page.getByLabel('KVK-nummer').fill(values['KVK-nummer']);
  await page.getByLabel('KVK-nummer').press('Enter');
  await expect(details.getByRole('status')).toContainText('Opgeslagen.');
  for (const [label, value] of Object.entries(values)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('button', { name: 'Gegevens opslaan' }).click();
  await expect(details).toHaveCount(0);
  await expect(page.getByLabel('Omschrijving regel 1')).toHaveValue('Advieswerk');
  // With an IBAN there is nothing to warn about.
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('confirm-finalize')).toBeVisible();
  await expect(page.getByTestId('confirm-finalize')).not.toContainText('IBAN');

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
  const { administration } = await openSetup(page, { named: false });
  // Without a name from the script the owner has to enter one here.
  const name = page.getByLabel(NAME);
  await expect(name).toHaveValue('');
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Vul een naam in.');
  await expect(name).toBeFocused();
  await name.fill(administration);
  await page.getByRole('button', { name: 'Opslaan en oude boekhouding importeren' }).click();
  await expect(page).toHaveURL(/\/instellingen\/import$/, { timeout: 20_000 });
  await expect(page.getByTestId('administration-name')).toHaveText(administration);
});
