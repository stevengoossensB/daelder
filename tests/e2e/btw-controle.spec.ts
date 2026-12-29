import { expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// The check before a VAT return: from the periods to a finding, its booking and an explanation (BE77).

const YEAR = new Date().getFullYear();

test('a double payment is found and explained', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  await page.goto('/bank');
  const tx = (day: string) => ({ date: `${YEAR}-01-${day}`, amountCents: -12100, name: 'Kantoorwinkel', iban: 'NL02TEST0000000055', description: `Bestelling ${day}` });
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(ingCsv('NL13TEST0123456789', [tx('05'), tx('10')])) });
  await expect(page.getByTestId('import-result').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -121,00');
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
  await page.keyboard.type('kantoor');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
  await page.keyboard.press('Enter');
  // Leaving before the booking is stored would cancel it.
  await expect(page.getByTestId('tx-row')).toHaveCount(1);

  await expect(async () => {
    await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
    await expect(page.getByTestId('vat-check-link-k1')).toHaveText('Controle voor de aangifte: 2 punten na te kijken', { timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId('vat-check-link-k2')).toContainText('niets na te kijken');
  await page.getByTestId('vat-check-link-k1').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Controle voor de btw-aangifte, kwartaal 1 ${YEAR}`, { timeout: 60_000 });
  await expect(page.getByTestId('check-deduction_without_document')).toContainText('EUR 21,00 btw afgetrokken');
  const double = page.getByTestId('check-double_payment');
  await expect(double).toContainText('EUR 121,00 is ook betaald op');
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/btw-controle.png`, fullPage: true });

  await double.getByText('Dit klopt').click();
  await double.getByRole('button', { name: 'Uitleg bewaren' }).click();
  await expect(double.getByRole('alert')).toContainText('Vul in waarom het klopt.');
  await double.getByLabel('Waarom klopt het?').fill('Twee aparte bestellingen');
  await double.getByRole('button', { name: 'Uitleg bewaren' }).click();
  await expect(double.getByTestId('explanation')).toContainText('Twee aparte bestellingen', { timeout: 20_000 });
  await expect(page.getByTestId('vat-check-open')).toHaveText('Er is 1 punt na te kijken.');
  await double.getByRole('button', { name: 'Uitleg intrekken' }).click();
  await expect(page.getByTestId('vat-check-open')).toHaveText('Er zijn 2 punten na te kijken.', { timeout: 20_000 });

  await page.getByTestId('check-deduction_without_document').getByRole('link', { name: 'Boeking bekijken' }).click();
  await expect(page.getByTestId('journal-list')).toContainText('Kantoorwinkel', { timeout: 60_000 });
});
