import { expect, test } from '@playwright/test';
import { createUserWithAdministration, addVirtualAuthenticator } from './helpers';

// BE55 and BE56 on the screen: a table from an earlier program with its PDF, all invented.

const YEAR = new Date().getFullYear();

test('a Belgian company imports its old sales invoices', async ({ page }) => {
  test.slow();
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
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  await page.goto('/verkoop');
  await page.getByRole('button', { name: 'Oude facturen inlezen' }).click();
  await expect(page.getByRole('heading', { name: 'Oude facturen inlezen' })).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  const table = [
    'Factuurnummer;Datum;Klant;Netto bedrag;Btw;Totaal;Openstaand',
    `OUD-1;01/03/${YEAR - 2};Klant Een BV;100,00;21,00;121,00;0`,
    `OUD-2;01/12/${YEAR - 1};Klant Twee BV;200,00;42,00;242,00;242,00`,
    `FOUT-1;01/12/${YEAR - 1};Klant Twee BV;200,00;42,00;250,00;0`,
  ].join('\r\n');
  const files = [
    { name: 'facturen.csv', mimeType: 'text/csv', buffer: Buffer.from(table) },
    { name: 'OUD-1.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 oud') },
  ];
  await page.getByLabel('Bestanden').setInputFiles(files);
  const rows = page.getByTestId('import-row');
  await expect(rows).toHaveCount(3, { timeout: 20_000 });
  const row = (number: string) => rows.filter({ hasText: number });
  await expect(row('OUD-1')).toContainText('Bewaren');
  await expect(row('OUD-2')).toContainText('nog open');
  await expect(row('FOUT-1')).toContainText('niet het totaal');
  await expect(row('FOUT-1').getByRole('checkbox')).toHaveCount(0);

  // Without the opening balance only the paid invoice can come in.
  await row('OUD-2').getByRole('checkbox').uncheck();
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/import.png`, fullPage: true });
  await page.getByTestId('import-confirm').click();
  await page.getByRole('button', { name: 'Ja, inlezen' }).click();
  await expect(page.getByTestId('import-result')).toContainText('1 betaald, bewaard zonder boeking', { timeout: 20_000 });

  await page.goto('/verkoop');
  await expect(page.getByTestId('imported-badge')).toHaveCount(1);
  await page.getByRole('link', { name: 'OUD-1' }).click();
  await expect(page.getByTestId('invoice-totals')).toContainText('Betaald', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Pdf bekijken' })).toBeVisible();
  await expect(page.getByTestId('journal-entry')).toHaveCount(0);
});
