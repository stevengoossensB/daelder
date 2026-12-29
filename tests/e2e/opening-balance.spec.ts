import { type Page, expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// Issue #36: switch without an auditfile. The whole way through the screens with invented figures: the balance, the open
// sales and purchase invoices, the check, and then a payment and what an invoice from before the start can do.

const YEAR = new Date().getFullYear();
const OLD = YEAR - 1;

interface Typed { contact: string; number: string; date: string; due?: string; total: string; vat?: string; open?: string }

async function typeInvoice(page: Page, n: number, contact: 'Klant' | 'Leverancier', i: Typed) {
  await page.getByRole('button', { name: 'Factuur toevoegen' }).click();
  await page.getByLabel(`${contact} ${n}`, { exact: true }).fill(i.contact);
  await page.getByLabel(`Factuurnummer ${n}`, { exact: true }).fill(i.number);
  await page.getByLabel(`Factuurdatum ${n}`, { exact: true }).fill(i.date);
  if (i.due) await page.getByLabel(`Vervaldatum ${n}`, { exact: true }).fill(i.due);
  await page.getByLabel(`Totaal incl. btw (EUR) ${n}`, { exact: true }).fill(i.total);
  if (i.vat) await page.getByLabel(`Waarvan btw (EUR) ${n}`, { exact: true }).fill(i.vat);
  if (i.open) await page.getByLabel(`Nog open (EUR) ${n}`, { exact: true }).fill(i.open);
}

test('start with an opening balance and open invoices', async ({ page }) => {
  test.setTimeout(180_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/instellingen/import');
  await page.getByRole('button', { name: 'Beginnen met een beginbalans' }).or(page.getByRole('link', { name: 'Beginnen met een beginbalans' })).click();
  await expect(page.getByRole('heading', { name: 'Beginnen met een beginbalans' })).toBeVisible({ timeout: 20_000 });

  // Step 1: a wrong amount and a difference are shown at once, and nothing typed is lost by a reload.
  await page.getByLabel('Beginnen op').selectOption(String(YEAR));
  await page.getByLabel('Debet 1000 Bank').fill('8.450,25');
  await page.getByLabel('Debet 1100 Debiteuren').fill('2.662,00');
  await page.getByLabel('Credit 1550 Btw-afdracht').fill('1.234,00');
  await page.getByLabel('Credit 1600 Crediteuren').fill('847,00');
  const equity = page.getByLabel('Credit 0500 Eigen vermogen');
  await equity.fill('9.031,2x');
  await expect(equity).toHaveAttribute('aria-invalid', 'true');
  await equity.fill('9.031,20');
  await expect(page.getByTestId('opening-difference')).toHaveText('EUR 0,05');
  await page.reload();
  await expect(page.getByLabel('Debet 1000 Bank')).toHaveValue('8.450,25', { timeout: 20_000 });
  await expect(page.getByLabel('Debet 1400 Te vorderen btw')).toHaveCount(0);
  await page.getByRole('button', { name: 'Verder' }).click();

  // Step 2: one whole, one partly paid, and one with the number of the first. The rows start empty.
  await typeInvoice(page, 1, 'Klant', { contact: 'Klant Zonnebloem B.V.', number: `F${OLD}-0040`, date: `${OLD}-12-02`, due: `${YEAR}-01-01`, total: '1.210,00' });
  await typeInvoice(page, 2, 'Klant', { contact: 'Bakkerij Zonsopgang', number: `F${OLD}-0041`, date: `${OLD}-12-10`, due: `${YEAR}-01-09`, total: '823,01', vat: '123,01', open: '702,00' });
  await typeInvoice(page, 3, 'Klant', { contact: 'Klant Zonnebloem B.V.', number: `F${OLD}-0040`, date: `${OLD}-12-20`, total: '500,00' });
  await expect(page.getByTestId('sales-rest')).toHaveText('EUR 250,00');
  await page.getByRole('button', { name: 'Verder' }).click();

  // Step 3: a supplier with two invoices, of which one is removed again, and one with a new name.
  await typeInvoice(page, 1, 'Leverancier', { contact: 'Drukkerij Letter', number: 'L-77', date: `${OLD}-12-18`, due: `${YEAR}-01-17`, total: '363,00', vat: '63,00' });
  await typeInvoice(page, 2, 'Leverancier', { contact: 'Drukkerij Letter', number: 'L-78', date: `${OLD}-12-19`, total: '10,00' });
  await typeInvoice(page, 3, 'Leverancier', { contact: 'Pand en Co', number: 'HUUR-12', date: `${OLD}-12-01`, total: '484' });
  await expect(page.getByTestId('purchases-rest')).toHaveText('EUR -10,00');
  await page.getByRole('button', { name: 'Factuur 2 verwijderen' }).click();
  await expect(page.getByTestId('opening-invoice')).toHaveCount(2);
  await expect(page.getByTestId('purchases-rest')).toHaveText('EUR 0,00');
  await page.getByRole('button', { name: 'Verder' }).click();

  // Step 4: what is still wrong, each with the way back, and what was typed is still there.
  const problems = page.getByTestId('opening-problems');
  await expect(problems).toContainText('niet in evenwicht', { timeout: 30_000 });
  await expect(problems).toContainText(`F${OLD}-0040`);
  await expect(page.getByTestId('opening-confirm')).toBeDisabled();
  await page.getByRole('button', { name: 'Naar stap 2: Verkoopfacturen' }).click();
  await expect(page.getByTestId('invoice-problems').first()).toContainText(`F${OLD}-0040`);
  await page.getByLabel('Factuurnummer 3', { exact: true }).fill(`F${OLD}-0042`);
  await page.getByRole('button', { name: /^1\. Beginbalans/ }).click();
  await equity.fill('9.031,25');
  await expect(page.getByTestId('opening-difference')).toHaveText('EUR 0,00');
  await page.getByRole('button', { name: /^4\. Controleren/ }).click();

  await expect(page.getByTestId('opening-documents').getByRole('row')).toHaveCount(6, { timeout: 30_000 });
  await expect(problems).toHaveCount(0);
  await expect(page.getByTestId('check-debtors')).toContainText('250,00');
  await expect(page.getByTestId('opening-warnings')).toContainText('kasstelsel');
  await expect(page.getByTestId('opening-final')).toContainText('behalve bij een bankrekening');
  await expect(page.getByTestId('opening-confirm')).toBeDisabled();
  await page.getByLabel(/EUR 250,00 debet op Debiteuren heeft geen factuur/).check();
  await page.getByTestId('opening-confirm').click();
  await page.getByRole('button', { name: 'Ja, boeken' }).click();
  await expect(page.getByTestId('opening-result')).toContainText('3 openstaande verkoopfacturen en 2 openstaande inkoopfacturen', { timeout: 30_000 });
  await expect(page.getByTestId('opening-result')).toContainText('4 nieuwe contacten');
  await expect(page.getByTestId('numbering-suggestion')).toContainText(`nummer F${YEAR}-0001`);

  // A second start is not possible, and the start is in the list of imports.
  await page.goto('/instellingen/import/beginbalans');
  await expect(page.getByTestId('opening-blocker')).toContainText(`al begonnen met een beginbalans op 1 januari ${YEAR}`, { timeout: 20_000 });
  await page.goto('/instellingen/import');
  await expect(page.getByTestId('previous-imports')).toContainText(`Beginbalans per 1 januari ${YEAR}`);
  await page.goto(`/rapporten/balans?datum=${YEAR}-01-01`);
  await expect(page.getByTestId('balance-status')).toHaveText('De balans is in evenwicht.');

  // The payment of an old invoice.
  await page.goto('/bank');
  const csv = ingCsv('NL61TEST0009999999', [{ date: `${YEAR}-01-10`, amountCents: 121000, name: 'Klant Zonnebloem B.V.', iban: 'NL91TEST0000000099', description: `F${OLD}-0040` }], 966025);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('suggestion').first()).toContainText(`F${OLD}-0040`, { timeout: 20_000 });
  await page.keyboard.press('1');
  await expect(page.getByTestId('suggestion').first()).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.');

  // The old invoice works like one from an auditfile: what is open, and no credit note from the screen.
  await page.goto('/verkoop');
  await expect(page.getByTestId('invoice-list').getByRole('row').filter({ hasText: `F${OLD}-0040` })).toContainText('Betaald');
  await page.getByRole('link', { name: `F${OLD}-0041` }).click();
  await expect(page.getByTestId('open-amount')).toHaveText(/702,00/, { timeout: 20_000 });
  await expect(page.getByTestId('imported-badge').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Creditfactuur maken' })).toHaveCount(0);

  // The old purchase cannot be reversed.
  await page.goto('/inkoop');
  await page.getByRole('row').filter({ hasText: 'Drukkerij Letter' }).getByRole('link').first().click();
  await expect(page.getByTestId('purchase-status').getByTestId('imported-badge')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Tegenboeken' })).toHaveCount(0);
});
