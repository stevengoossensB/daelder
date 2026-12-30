import { type Page, expect, test } from './test';
import { newOwner } from './access';
import { ownerQuery } from './helpers';

// The link to pay online: the fixed one of the settings, the one pasted on a draft, and what ends up on the
// final invoice (PLAN.md fase 24).

const YEAR = new Date().getFullYear();
const FIXED = 'https://betalen.example/pay/{factuurnummer}?bedrag={bedrag}';
const PASTED = `https://verzoek.example/t/${'a1b2c3d4'.repeat(20)}`;

async function noSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
}

test('a fixed link and a pasted one, from settings to the final invoice', async ({ page }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await ownerQuery("update administrations set kvk_number = '12345678', vat_id = 'NL123456789B01', address_line1 = 'Teststraat 1', postal_code = '1234 AB', city = 'Utrecht', iban = 'NL91ABNA0417164300' where name = $1", [administration]);

  // A wrong link is refused, a right one shows what it becomes
  await page.goto('/instellingen');
  const field = page.getByLabel('Betaallink', { exact: true });
  const result = page.getByTestId('payment-link-result');
  const save = page.getByRole('button', { name: 'Factuurinstellingen opslaan' });
  await field.fill('http://betalen.example/pay');
  await expect(result).toHaveText('De betaallink moet beginnen met https://.');
  await save.click();
  await expect(page.getByTestId('form-error')).toContainText('moet beginnen met https://');
  await field.fill('https://betalen.example/pay?x={totaal}');
  await expect(result).toContainText('Onbekend invulveld');
  await field.fill('https://betalen.example/pay');
  await expect(page.getByTestId('payment-link-same')).toBeVisible();
  await field.fill(FIXED);
  await expect(page.getByTestId('payment-link-same')).toHaveCount(0);
  await expect(result).toHaveText('Bijvoorbeeld: https://betalen.example/pay/2026-0042?bedrag=121.00');
  await save.click();
  await expect(page.getByText('Factuurinstellingen opgeslagen.')).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue(FIXED);
  await noSidewaysScroll(page);

  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('5678 CD');
  await page.getByLabel('Plaats', { exact: true }).fill('Amsterdam');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('Prijs regel 1').fill('100,00');
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });

  // The fixed link counts until something is pasted
  const hint = page.getByTestId('payment-link-hint');
  const confirm = page.getByTestId('confirm-finalize');
  const finalize = page.getByRole('button', { name: 'Definitief maken' });
  await expect(hint).toHaveText('Leeg: de vaste link naar betalen.example.');
  await finalize.click();
  await expect(confirm).toContainText('Online betalen gaat via betalen.example.');
  await expect(confirm).not.toContainText('Controleer');

  await field.fill('verzoek.example/t/abc');
  await expect(hint).toHaveText('De betaallink moet beginnen met https://.');
  await expect(confirm).not.toContainText('Online betalen');
  await field.fill(PASTED);
  await expect(hint).toHaveText('Gaat naar verzoek.example.');
  await expect(confirm).toContainText('Online betalen gaat via verzoek.example, niet via je vaste link naar betalen.example. Controleer of deze link van jou is en over EUR 121,00 gaat.');
  await noSidewaysScroll(page);

  // Emptying the field removes the pasted link
  const saveDraft = page.getByRole('button', { name: 'Opslaan', exact: true });
  await saveDraft.click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await page.reload();
  await expect(field).toHaveValue(PASTED);
  await field.fill('');
  await saveDraft.click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await page.reload();
  await expect(field).toHaveValue('');

  await field.fill(PASTED);
  await finalize.click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toHaveText(`${YEAR}-0001`, { timeout: 20_000 });
  const link = page.getByRole('link', { name: 'verzoek.example' });
  await expect(link).toHaveAttribute('href', PASTED);
  await expect(link).toHaveAttribute('target', '_blank');
  await noSidewaysScroll(page);

  // A credit note asks for no payment
  await page.getByRole('button', { name: 'Creditfactuur maken' }).click();
  await expect(page.getByTestId('credited-invoice')).toBeVisible();
  await expect(field).toHaveCount(0);
  await finalize.click();
  await expect(confirm).toBeVisible();
  await expect(confirm).not.toContainText('Online betalen');
});
