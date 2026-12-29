import { expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { pdfBytes } from '../helpers/purchases';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// A payment booked as costs without a receipt: found from the yearly check, asked for, added and taken away again (BE73).

const YEAR = new Date().getFullYear();

test('a payment without a receipt gets one', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  await page.goto('/bank');
  const file = ingCsv('NL13TEST0123456789', [{ date: `${YEAR}-01-10`, amountCents: -12100, name: 'Kantoorwinkel', description: 'Bestelling 77' }]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(file) });
  await expect(page.getByTestId('import-result').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -121,00');
  await page.keyboard.press('d');
  const account = page.getByRole('combobox', { name: 'Grootboekrekening' });
  await expect(account).toBeFocused();
  await page.keyboard.type('kantoor');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.', { timeout: 20_000 });

  await page.goto(`/rapporten/jaarcontrole?jaar=${YEAR}`);
  await page.locator('[data-key="without_document"]').getByRole('link', { name: 'Bekijken' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Betalingen zonder bon, ${YEAR}`, { timeout: 60_000 });
  await expect(page.getByTestId('without-document')).toContainText('1 betaling zonder bon, samen EUR 121,00');
  const payment = page.getByTestId('payment');
  await expect(payment).toContainText('Btw afgetrokken: EUR 21,00');

  await payment.getByText('Factuur opvragen').click();
  await expect(payment.getByTestId('request')).toContainText('Bestelling 77');
  await expect(payment.getByRole('link', { name: 'Openen in je mailprogramma' })).toHaveAttribute('href', /^mailto:\?subject=Factuur%20gevraagd/);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/zonder-bon.png`, fullPage: true });

  await payment.getByText('Bon toevoegen').click();
  await payment.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(payment.getByRole('alert')).toContainText('Kies een bestand.');
  await payment.getByLabel('Bestand').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdfBytes()) });
  await payment.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(page.getByTestId('without-document')).toContainText('Bij elke betaling in deze periode zit een bon.', { timeout: 20_000 });

  await page.getByRole('link', { name: 'Toon 1 met toegevoegde bon' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Betalingen met toegevoegde bon, ${YEAR}`);
  const download = page.waitForEvent('download');
  await payment.getByRole('link', { name: 'bon.pdf' }).click();
  expect((await download).suggestedFilename()).toBe('bon.pdf');
  await payment.getByRole('button', { name: 'Loskoppelen' }).click();
  await expect(page.getByTestId('without-document')).toContainText('1 betaling zonder bon', { timeout: 20_000 });
});
