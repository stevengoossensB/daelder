import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';
import { ingCsv } from '../helpers/bank';

// Suggested booking rules: one is accepted, one is changed first and one is dismissed (BE76). Only invented data.

test('suggested booking rules are accepted, changed and dismissed', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const shops = [['Cloudhost Noord', '55'], ['Drukkerij Zuid', '66'], ['Bakker Oost', '77']] as const;
  const date = (i: number) => new Date(Date.now() - (30 - i) * 86_400_000).toISOString().slice(0, 10);

  // Booked with a temporary rule per shop, which is then deleted.
  await page.goto('/bank/regels');
  await page.getByLabel('Naam', { exact: true }).fill('Tijdelijk');
  await page.getByLabel('Veld', { exact: true }).selectOption('description');
  await page.getByLabel('Waarde', { exact: true }).fill('Bestelling');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).selectOption({ label: '4220 - Hosting en domeinen' });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByTestId('rule-row').filter({ hasText: 'Tijdelijk' })).toHaveCount(1);
  await page.goto('/bank');
  // One transaction is left over: without any, the page has no result to show.
  const csv = ingCsv('NL61TEST0009999996', [{ date: date(0), amountCents: -1, name: 'Iemand anders', iban: 'NL02TEST0000000088' }, ...[0, 1, 2].flatMap((i) => shops.map(([name, n]) => ({ date: date(i * 9), amountCents: -1000 - i, name, iban: `NL02TEST00000000${n}`, description: 'Bestelling' })))]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('import-result').first()).toBeVisible({ timeout: 30_000 });
  await page.goto('/bank');
  await page.getByRole('button', { name: 'Bevestig alle voorstellen' }).click();
  await page.getByRole('button', { name: 'Ja, boek alles' }).click();
  await expect(page.getByTestId('confirm-all-result')).toContainText('9 transacties geboekt', { timeout: 30_000 });
  await page.goto('/bank/regels');
  await expect(page.getByTestId('rule-suggestion')).toHaveCount(0);
  await page.getByTestId('rule-row').getByRole('button', { name: 'Verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, verwijderen' }).click();

  const suggestion = (name: string) => page.getByTestId('rule-suggestion').filter({ hasText: name });
  await expect(page.getByTestId('rule-suggestion')).toHaveCount(3, { timeout: 20_000 });
  await expect(suggestion('Cloudhost Noord')).toContainText('Op basis van 3 boekingen');
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/regelvoorstel.png`, fullPage: true });
  await page.goto('/bank');
  await page.getByRole('link', { name: '3 voorgestelde boekingsregels' }).click();

  await suggestion('Cloudhost Noord').getByRole('button', { name: 'Regel maken' }).click();
  await expect(page.getByTestId('rule-row').filter({ hasText: 'Cloudhost Noord' })).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('rule-suggestion')).toHaveCount(2);
  await suggestion('Drukkerij Zuid').getByRole('button', { name: 'Aanpassen' }).click();
  await page.getByLabel('Naam', { exact: true }).fill('Drukwerk');
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByTestId('rule-row').filter({ hasText: 'Drukwerk' })).toHaveCount(1, { timeout: 20_000 });
  await suggestion('Bakker Oost').getByRole('button', { name: 'Niet meer voorstellen' }).click();
  await expect(page.getByTestId('rule-suggestions')).toHaveCount(0, { timeout: 20_000 });
  await page.reload();
  await expect(page.getByTestId('rule-row')).toHaveCount(2);
  await expect(page.getByTestId('rule-suggestions')).toHaveCount(0);
});
