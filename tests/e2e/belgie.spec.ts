import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// A Belgian administration through the UI: the choice at the start, monthly VAT returns, an invoice in the
// VAT overview, closing the month, the file for Intervat and the client listing.

const YEAR = new Date().getFullYear() - 1;

async function bookInvoice(page: Page, date: string): Promise<void> {
  await page.goto('/verkoop/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByLabel('Factuurdatum').fill(date);
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('Aantal regel 1').fill('4');
  await page.getByLabel('Prijs regel 1').fill('100,00');
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByLabel('Omzetrekening regel 1').selectOption({ label: '700000 - Omzet' });
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
}

test('a Belgian company from the first setup to a closed month and its file for Intervat', async ({ page }) => {
  // Many screens in one test, which the dev server may still have to compile.
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');

  // Step 1: the Netherlands is preselected; Belgium has its own legal forms.
  const country = page.getByLabel('Land van je boekhouding');
  await expect(country).toHaveValue('NL');
  await country.selectOption({ label: 'België' });
  await expect(page.getByRole('radio', { name: 'Vennootschap' })).toBeChecked();
  for (const name of ['Maatschap', 'Vzw of stichting']) await expect(page.getByRole('radio', { name })).toBeDisabled();
  await page.getByRole('button', { name: 'Verder' }).click();

  // Step 2: an invalid enterprise number is refused.
  await expect(page.getByLabel('KVK-nummer')).toHaveCount(0);
  await page.getByLabel('Ondernemingsnummer').fill('1234');
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(page.getByTestId('form-error')).toContainText('ondernemingsnummer');
  const values = { Ondernemingsnummer: '0999999922', 'Btw-nummer': 'BE0999999922', Adres: 'Teststraat 1', Postcode: '2000', Plaats: 'Antwerpen', IBAN: 'BE68539007547034', 'E-mailadres': 'info@example.test' };
  for (const [label, value] of Object.entries(values)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('button', { name: 'Verder' }).click();

  // Step 3: monthly returns.
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByLabel('Btw-aangifte').selectOption({ label: 'Per maand' });
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  await page.goto('/instellingen');
  for (const [label, value] of Object.entries(values)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  await expect(page.getByLabel('Btw-aangifte').locator('option:checked')).toHaveText('Per maand');

  // A Belgian customer with a VAT number, and an invoice above the threshold of the client listing.
  await page.goto('/contacten/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('9000');
  await page.getByLabel('Plaats', { exact: true }).fill('Gent');
  await page.getByLabel('Btw-nummer').fill('BE0876543270');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 20_000 });
  await bookInvoice(page, `${YEAR}-01-15`);

  // The VAT overview has grids instead of rubrics, with the lines behind them.
  await page.goto(`/rapporten/btw?jaar=${YEAR}&periode=m1`);
  await expect(page.getByTestId('grid-03')).toHaveText('EUR 400,00');
  await expect(page.getByTestId('grid-54')).toHaveText('EUR 84,00');
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 84,00');
  await page.getByTestId('grid-03').click();
  await expect(page.getByTestId('vat-drilldown').getByTestId('drill-line')).toHaveCount(1);

  // Close January; only then there is a file for Intervat.
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('period-payable-m1')).toHaveText('EUR 84,00');
  await expect(page.getByTestId('intervat-m1')).toHaveCount(0);
  await page.getByTestId('close-period-m1').click();
  await page.getByRole('button', { name: 'Ja, periode afsluiten' }).click();
  await expect(page.getByTestId('period-status-m1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('period-status-m2')).toHaveText('Open');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('intervat-m1').getByRole('button').first().click()]);
  expect(download.suggestedFilename()).toMatch(/\.xml$/);
  const xml = readFileSync(await download.path(), 'utf8');
  expect(xml).toContain('GridNumber="54">84.00<');

  await page.goto(`/rapporten/klantenlisting?jaar=${YEAR}`);
  await expect(page.getByTestId('listing-row')).toHaveCount(1);
  await expect(page.getByTestId('listing-row')).toContainText('EUR 400,00');
  await expect(page.getByTestId('client-listing')).toBeVisible();
});
