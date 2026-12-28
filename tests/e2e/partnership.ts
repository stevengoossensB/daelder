import { type Page, expect } from '@playwright/test';
import { type CsvTx, ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

/** A new owner who registered and stands at the first setup. */
export async function startSetup(page: Page) {
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(user.registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  return user;
}

export async function fillPartner(page: Page, n: number, name: string, share?: string): Promise<void> {
  await page.getByLabel(`Naam vennoot ${n}`).fill(name);
  if (share !== undefined) await page.getByLabel(`Aandeel vennoot ${n} (%)`).fill(share);
}

/** From the filled-in setup screen to the dashboard. */
export async function finishSetup(page: Page, startDate: string, administration: string): Promise<void> {
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill(startDate);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
}

/** Imports invented transactions and opens the processing screen. */
export async function importAndProcess(page: Page, txs: readonly CsvTx[]): Promise<void> {
  await page.goto('/bank');
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(ingCsv('NL61TEST0009999999', txs)) });
  await expect(page.getByTestId('count-new')).toHaveText(String(txs.length), { timeout: 20_000 });
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(txs.length);
}

export async function selectTransaction(page: Page, counterparty: string): Promise<void> {
  await page.getByTestId('tx-row').filter({ hasText: counterparty }).click();
  await expect(page.getByTestId('tx-counterparty')).toHaveText(counterparty);
}

/** Books the selected transaction on an account (key D); with VAT returns also "Geen btw". */
export async function bookDirect(page: Page, account: string, left: number, { withVat = false } = {}): Promise<void> {
  await page.keyboard.press('d');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).fill(account);
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).press('Enter');
  if (withVat) {
    const vat = page.getByRole('combobox', { name: 'Btw-code' });
    await expect(vat).toBeFocused();
    await vat.fill('Geen btw');
    await vat.press('Enter');
  }
  await expect(page.getByTestId('tx-row')).toHaveCount(left);
}
