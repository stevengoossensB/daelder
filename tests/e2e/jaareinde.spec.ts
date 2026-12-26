import { type Page, expect, test } from '@playwright/test';
import { ublBytes } from '../helpers/ubl';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// The end of a Belgian year through the UI: an asset with its depreciation, an invoice spread over two years
// and the yearly check with an explanation.

const YEAR = new Date().getFullYear() - 1;

async function belgianAdministration(page: Page): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Land van je boekhouding').selectOption({ label: 'België' });
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Ondernemingsnummer').fill('0999999922');
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
  return administration;
}

test('an asset, an invoice over two years and the yearly check', async ({ page }) => {
  test.slow();
  const administration = await belgianAdministration(page);

  // An asset from the previous bookkeeping, and the depreciation of the year as a draft.
  await page.getByRole('navigation').first().getByRole('link', { name: 'Rapporten' }).click();
  await page.getByRole('main').getByRole('link', { name: /^Jaareinde/ }).click();
  await page.getByRole('main').getByRole('link', { name: /^Activaregister/ }).click();
  await page.getByRole('button', { name: 'Activum toevoegen' }).click();
  await expect(page).toHaveURL(/\/activa\/nieuw$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Naam').fill('Server');
  await page.getByLabel('Aanschafwaarde').fill('3.000,00');
  await page.getByLabel('In gebruik vanaf').fill(`${YEAR}-07-01`);
  await page.getByLabel('Gebruiksduur in jaren').fill('3');
  await page.getByRole('button', { name: 'Toevoegen' }).click();
  // Without an account it is refused, and what was typed stays.
  await expect(page.getByTestId('asset-form').getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel('Naam')).toHaveValue('Server');
  await page.getByLabel('Rekening (alleen zonder inkoopstuk)').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(page.getByTestId('asset')).toContainText('Server', { timeout: 20_000 });
  await page.goto(`/rapporten/jaareinde/activa?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: `Concept voor ${YEAR} maken` }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });

  // An invoice of December that partly belongs to the next year.
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('upload-input').setInputFiles({ name: 'polis.xml', mimeType: 'text/xml', buffer: Buffer.from(ublBytes({ issueDate: `${YEAR}-12-01`, buyer: { name: administration } })) });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '612300 Software en abonnementen' });
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await page.getByRole('link', { name: 'Over twee jaren verdelen' }).click({ timeout: 20_000 });
  await expect(page).toHaveURL(/overlopend\/nieuw/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Bedrag voor dat jaar').fill('60,00');
  await page.getByRole('button', { name: 'Beide concepten maken' }).click();
  await expect(page.getByTestId('accrual')).toContainText('EUR 60,00', { timeout: 20_000 });

  // The yearly check names the drafts; making them final solves it.
  await page.goto(`/rapporten/jaarcontrole?jaar=${YEAR}`);
  await expect(page.getByTestId('step-year_end')).toContainText('1 verdeling over twee jaren');
  await page.goto(`/rapporten/jaareinde/overlopend?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Beide definitief maken' }).click();
  await expect(page.getByTestId('accrual')).toContainText('Geboekt', { timeout: 20_000 });
  await page.goto(`/rapporten/jaarcontrole?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');

  // The account of the server is empty in the ledger: explained, with a name.
  const finding = page.getByTestId('finding').filter({ hasText: 'register' });
  await finding.getByText('Dit klopt').click();
  await finding.getByLabel('Waarom klopt het?').fill('Beginbalans volgt nog');
  await finding.getByRole('button', { name: 'Uitleg bewaren' }).click();
  await expect(page.getByTestId('explanation')).toContainText('Beginbalans volgt nog', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Uitleg intrekken' }).click();
  await expect(page.getByTestId('explanation')).toHaveCount(0, { timeout: 20_000 });
});
