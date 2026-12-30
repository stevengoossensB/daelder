import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { painErrors } from '../helpers/sepa';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// Paying a purchase invoice with a SEPA file (BE92): choose, a wrong account, download, the warning for a second file, withdraw.

const OWN = 'BE68539007547034';

test('pay an invoice with a file for the bank', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/inkoop/betalen');
  await expect(page.getByTestId('nothing-to-pay')).toBeVisible();

  // An own bank account and a booked invoice, read by the mocked extraction.
  await page.goto('/bank');
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(ingCsv(OWN, [{ date: '2026-03-01', amountCents: 100_000, name: 'Klant' }])) });
  await expect(page.getByTestId('import-result').first()).toBeVisible({ timeout: 20_000 });
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name: 'hosting.pdf', mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`) });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });

  await page.goto('/inkoop');
  await page.getByRole('button', { name: 'Betalen', exact: true }).click();
  await expect(page.getByTestId('payable')).toContainText('VH-2026-0042', { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('checkbox', { name: /Voorbeeld Hosting/ }).check();
  await expect(page.getByLabel('Te betalen (EUR)')).toHaveValue('121,00');
  await expect(page.getByLabel('Mededeling')).toHaveValue('VH-2026-0042');
  await expect(page.getByTestId('payment-total')).toContainText('EUR 121,00');
  // A wrong account is refused, and what was typed stays.
  await page.getByLabel('IBAN van de leverancier').fill('NL91 ABNA 0417 1643 01');
  await page.getByRole('button', { name: 'Betaalbestand maken' }).click();
  await expect(page.getByTestId('form-error')).toContainText('controlegetal', { timeout: 20_000 });
  await page.getByLabel('IBAN van de leverancier').fill('NL91 ABNA 0417 1643 00');
  await page.getByRole('button', { name: 'Betaalbestand maken' }).click();
  await expect(page).toHaveURL(/\/inkoop\/betalen\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByTestId('payment')).toContainText('NL91ABNA0417164300');

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Bestand downloaden' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^BET-.*\.xml$/);
  const xml = await readFile(await download.path(), 'utf8');
  expect(await painErrors(xml)).toEqual([]);
  expect(xml).toContain('<InstdAmt Ccy="EUR">121.00</InstdAmt>');

  // The same invoice again: first a warning.
  await page.getByRole('button', { name: 'Terug naar betalen' }).click();
  await expect(page.getByTestId('payable-warning')).toContainText('zit al voor EUR 121,00', { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('checkbox', { name: /Voorbeeld Hosting/ }).check();
  await page.getByRole('button', { name: 'Betaalbestand maken' }).click();
  await expect(page.getByTestId('form-error')).toContainText('nog niet geboekt', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Nagekeken, maak het bestand toch' })).toBeVisible();

  await page.getByRole('link', { name: /^Betaaldatum/ }).click();
  await page.getByRole('button', { name: 'Betaalbestand intrekken' }).click();
  await expect(page.getByTestId('payment-file-status')).toHaveText('Ingetrokken', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Terug naar betalen' }).click();
  await expect(page.getByTestId('payable')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('payable-warning')).toHaveCount(0);
});
