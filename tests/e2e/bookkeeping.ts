import { type Page, expect } from '@playwright/test';

/** Fills the company data and creates the customer "Klant BV" (needed before the first final invoice). */
export async function prepareInvoicing(page: Page): Promise<void> {
  await page.goto('/instellingen');
  await page.getByLabel('Adres', { exact: true }).fill('Dorpsstraat 1');
  await page.getByLabel('Postcode', { exact: true }).fill('1234 AB');
  await page.getByLabel('Plaats', { exact: true }).fill('Utrecht');
  await page.getByLabel('KVK-nummer').fill('12345678');
  await page.getByLabel('Btw-id').fill('NL123456789B01');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success').first()).toHaveText('Bedrijfsgegevens opgeslagen.');

  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('5678 CD');
  await page.getByLabel('Plaats', { exact: true }).fill('Amsterdam');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
}

/** Creates the customer "Kunde GmbH" in Germany, with a VAT id. */
export async function createEuCustomer(page: Page): Promise<void> {
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Kunde GmbH');
  await page.getByLabel('Land', { exact: true }).fill('DE');
  await page.getByLabel('Btw-id').fill('DE123456789');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
}

/** Creates a draft invoice of 2 x EUR 100,00 at 21% dated `date`; returns its id. The draft is saved, not final. */
export async function draftInvoice(page: Page, date: string): Promise<string> {
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByLabel('Factuurdatum').fill(date);
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  const id = page.url().split('/').pop()!;
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('Aantal regel 1').fill('2');
  await page.getByLabel('Prijs regel 1').fill('100,00');
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByLabel('Omzetrekening regel 1').selectOption({ label: '8000 - Omzet' });
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  return id;
}

/** Books a final invoice of EUR 200,00 + EUR 42,00 VAT dated `date`; returns its id. */
export async function bookInvoice(page: Page, date: string): Promise<string> {
  const id = await draftInvoice(page, date);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
  return id;
}
