import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration } from '../helpers';
import { address, shot, waitMail } from './helpers';

// docs/beslissingen-belgie.md BE66: a mailed Belgian invoice has the e-invoice with it.

const YEAR = new Date().getFullYear();

test('a Belgian invoice is mailed with the PDF and the e-invoice', async ({ page }) => {
  test.slow();
  const { registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 30_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Land van je boekhouding').selectOption({ label: 'België' });
  await page.getByRole('radio', { name: 'Ja, per kwartaal' }).check();
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toBeVisible({ timeout: 30_000 });

  await page.goto('/contacten/nieuw');
  await page.waitForLoadState('networkidle');
  const customer = address('klant');
  for (const [label, value] of Object.entries({ Bedrijfsnaam: 'Klant BV', Adres: 'Kerkstraat 2', Postcode: '9000', Plaats: 'Gent', 'Btw-nummer': 'BE0876543270', 'E-mailadres': customer })) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 30_000 });

  await page.goto('/verkoop/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  const details = page.getByTestId('seller-details');
  await expect(details).toBeVisible({ timeout: 30_000 });
  for (const [label, value] of Object.entries({ Ondernemingsnummer: '0999999922', 'Btw-nummer': 'BE0999999922', Adres: 'Teststraat 1', Postcode: '2000', Plaats: 'Antwerpen', IBAN: 'BE68539007547034', 'E-mailadres': 'info@example.test' })) await details.getByLabel(label, { exact: true }).fill(value);
  await details.getByRole('button', { name: 'Gegevens opslaan' }).click();
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('Prijs regel 1').fill('100,00');
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 30_000 });

  await page.goto(`${page.url()}/mailen`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('mail-attachments')).toHaveText(`factuur-${YEAR}-0001.pdf en de e-factuur (UBL)`);
  await expect(page.getByTestId('mail-notes')).toContainText('via Peppol');
  await shot(page, 'mailen-belgie');
  await page.getByRole('button', { name: 'Versturen' }).click();
  await expect(page.getByTestId('mail-history-item')).toContainText('met de e-factuur', { timeout: 30_000 });
  await shot(page, 'factuur-gemaild-belgie');
  const mail = await waitMail(customer, /Factuur/);
  expect(mail).toMatchObject({ attachment: { filename: `factuur-${YEAR}-0001.pdf` }, eInvoice: { filename: `factuur-${YEAR}-0001.xml` } });
  expect(mail.eInvoice!.xml).toContain('<cbc:PayableAmount currencyID="EUR">121.00</cbc:PayableAmount>');
});
