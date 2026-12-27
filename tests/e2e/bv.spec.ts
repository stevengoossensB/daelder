import { type Page, expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// A bv (phase 11), from the first setup to appropriating the result of a closed year. Invented data.

const YEAR = new Date().getFullYear() - 1;

/** Books the selected transaction straight on an account (key D); without VAT returns, Enter books at once. */
async function bookDirect(page: Page, counterparty: string, account: string, left: number): Promise<void> {
  await page.getByTestId('tx-row').filter({ hasText: counterparty }).click();
  await expect(page.getByTestId('tx-counterparty')).toHaveText(counterparty);
  await page.keyboard.press('d');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).fill(account);
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).press('Enter');
  await expect(page.getByTestId('tx-row')).toHaveCount(left);
}

test('a bv, from the first setup to appropriating the result', async ({ page }) => {
  // Every screen once: more than the default 30 s while the dev server still compiles them.
  test.setTimeout(240_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });

  // Choosing a bv says beforehand what is not possible.
  const limits = page.getByTestId('private-limited-limits');
  await expect(limits).toHaveCount(0);
  await page.getByRole('radio', { name: 'Bv' }).check();
  await expect(limits).toContainText('fiscale eenheid');
  await expect(limits).toContainText('gebroken of verlengd boekjaar');
  await expect(limits).toContainText('maand');
  await expect(limits).toContainText('salarisadministratie');
  await expect(limits).toContainText('minstens 20% van de stemmen');
  await expect(limits).toContainText('Elke bv is een eigen administratie');
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
  await expect(page.getByTestId('company-notices')).toHaveCount(0);

  // Bank: capital, a payment to the shareholder, turnover and corporate income tax
  const csv = ingCsv('NL61TEST0009999999', [
    { date: `${YEAR}-02-01`, amountCents: 1000000, name: 'Oprichter', description: 'Storting kapitaal' },
    { date: `${YEAR}-03-01`, amountCents: -5000, name: 'Winkel', description: 'Eigen aankoop' },
    { date: `${YEAR}-04-01`, amountCents: 500000, name: 'Klant', description: 'Advies' },
    { date: `${YEAR}-05-01`, amountCents: -19000, name: 'Belastingdienst', description: 'Voorlopige aanslag' },
  ]);
  await page.goto('/bank');
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('4', { timeout: 20_000 });
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(4);
  await page.getByTestId('tx-row').filter({ hasText: 'Winkel' }).click();
  await expect(page.getByTestId('tx-counterparty')).toHaveText('Winkel');
  await expect(page.getByRole('button', { name: 'Rekening-courant aandeelhouder P' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/privé/i);
  await page.keyboard.press('p');
  await expect(page.getByTestId('tx-row')).toHaveCount(3);
  await bookDirect(page, 'Oprichter', 'Geplaatst kapitaal', 2);
  await bookDirect(page, 'Klant', 'Omzet', 1);
  await bookDirect(page, 'Belastingdienst', '9000', 0);

  await page.goto('/bank/regels');
  await expect(page.getByLabel('Actie').locator('option')).toContainText(['Boeken op rekening', 'Rekening-courant aandeelhouder']);

  // Profit and loss with the result before and after tax
  await page.goto(`/rapporten/winst-verlies?jaar=${YEAR}`);
  await expect(page.getByTestId('pl-before-tax')).toHaveText('EUR 5.000,00');
  await expect(page.getByTestId('pl-tax')).toHaveText('EUR 190,00');
  await expect(page.getByTestId('pl-result')).toHaveText('EUR 4.810,00');

  await page.goto(`/rapporten/balans?datum=${YEAR}-12-31`);
  await expect(page.getByTestId('balance-before-appropriation')).toHaveText('Deze balans is van voor de resultaatbestemming.');
  await expect(page.getByRole('row').filter({ hasText: 'Rekening-courant aandeelhouder' })).toContainText('50,00');

  // Before the year is closed there is nothing to appropriate.
  await page.goto(`/rapporten/resultaatbestemming?jaar=${YEAR}`);
  await expect(page.getByTestId('appropriation-not-closed')).toBeVisible();

  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('annual-accounts-terms')).toContainText('Termijnen jaarrekening');
  await expect(page.getByRole('link', { name: 'Resultaat bestemmen' })).toHaveCount(0);
  await page.getByTestId('close-year').click();
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('year-status')).toContainText('Resultaat na belasting: EUR 4.810,00, geboekt naar onverdeeld resultaat.');
  await expect(page.getByTestId('year-status')).not.toContainText(/privé|aandeelhouder:/i);

  await page.goto('/');
  await expect(page.getByTestId('company-notices')).toContainText('nog niet bestemd');

  // Appropriate the result: a dividend with withholding, the rest to the reserves
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await page.getByRole('link', { name: 'Resultaat bestemmen' }).click();
  await expect(page).toHaveURL(new RegExp(`/rapporten/resultaatbestemming\\?jaar=${YEAR}$`), { timeout: 20_000 });
  await expect(page.getByTestId('appropriation-result')).toHaveText('EUR 4.810,00');
  await expect(page.getByTestId('appropriation-reserves')).toHaveText('EUR 0,00');
  const dividend = page.getByLabel('Dividend met 15% inhouding');
  await dividend.fill('duizend');
  await dividend.press('Enter');
  await expect(page.getByTestId('form-error')).toContainText('vul een geldig bedrag in');
  await dividend.fill('1.000,00');
  await dividend.press('Enter');
  await expect(page.getByTestId('appropriation-created')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('appropriation-warnings')).toContainText('EUR 150,00 dividendbelasting');

  // One draft at a time
  await page.reload();
  await expect(page.getByTestId('appropriation-draft')).toBeVisible();
  await page.getByRole('link', { name: 'Naar het concept' }).click();
  await expect(page.getByTestId('entry-line')).toHaveCount(4, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });

  // After it: no notice on the balance sheet, and the dividend and its tax are owed
  await page.goto('/rapporten/balans');
  await expect(page.getByTestId('balance-status')).toBeVisible();
  await expect(page.getByTestId('balance-before-appropriation')).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: /Te betalen dividend(?!belasting)/ })).toContainText('850,00');
  await expect(page.getByRole('row').filter({ hasText: 'Te betalen dividendbelasting' })).toContainText('150,00');
  await expect(page.getByRole('row').filter({ hasText: 'Overige reserves' })).toContainText('3.810,00');
  await page.goto('/');
  await expect(page.getByTestId('dashboard')).toBeVisible();
  await expect(page.getByTestId('company-notices')).toHaveCount(0);
});
