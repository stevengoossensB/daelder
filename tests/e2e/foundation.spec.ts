import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { bookDirect, finishSetup, importAndProcess, selectTransaction, startSetup } from './partnership';

// The stichting and vereniging (phase 15), from the first setup to closing the year. Invented data.

const YEAR = new Date().getFullYear() - 1;

const pdf = () =>
  Buffer.from(
    `%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R /Size 4 >>\n%%EOF\n`,
    'latin1',
  );

/** Such an organisation has no owner, so no screen says anything about private. */
async function noPrivate(page: Page): Promise<void> {
  await expect(page.getByRole('main')).not.toContainText(/priv[eé]/i, { useInnerText: true });
}

/** The first setup of a stichting or vereniging, with what step 1 says beforehand. */
async function setUp(page: Page, { withVat }: { withVat: boolean }): Promise<void> {
  const { administration } = await startSetup(page);
  const limits = page.getByTestId('foundation-limits');
  await expect(limits).toHaveCount(0);
  await page.getByRole('radio', { name: 'Stichting of vereniging', exact: true }).check();
  for (const text of ['ledenadministratie en contributie innen', 'begroting', 'aangifte vennootschapsbelasting', 'ANBI', 'gedeeltelijke btw-aftrek']) await expect(limits).toContainText(text);
  await expect(limits).toContainText('Daelder verdeelt de btw-aftrek niet. Dat bereken je zelf.');
  await expect(limits).toContainText('met de cijfers van het hele jaar');
  await expect(limits).toContainText('binnen zes maanden na het boekjaar op internet');
  await expect(limits).toContainText('Daelder rekent dat niet uit.');
  if (!withVat) await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await noPrivate(page);
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(page.getByTestId('partner-row')).toHaveCount(0);
  await finishSetup(page, `${YEAR}-01-01`, administration);
}

/** Books a receipt of 121,00 and records that a new person paid it in advance. */
async function advanceReceipt(page: Page, person: string, { withVat }: { withVat: boolean }): Promise<void> {
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf() });
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-05-02`);
  await page.getByLabel('Vervaldatum').fill(`${YEAR}-05-16`);
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4750 Kosten van activiteiten' });
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 121,00', { timeout: 20_000 });
  await noPrivate(page);
  await page.getByRole('button', { name: 'Voorgeschoten', exact: true }).click();
  const form = page.getByTestId('advance-form');
  await expect(form.getByLabel('Datum')).toHaveValue(`${YEAR}-05-02`);
  await expect(form.getByTestId('advance-vat-hint')).toHaveCount(withVat ? 1 : 0);
  await form.getByLabel('Voorgeschoten door').selectOption({ label: 'Nieuwe persoon' });
  await expect(form.getByRole('button', { name: 'Vastleggen' })).toBeDisabled();
  await form.getByLabel('Naam').fill(person);
  await form.getByRole('button', { name: 'Vastleggen' }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('Betaald', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Voorgeschoten terugdraaien' })).toBeVisible();
  await noPrivate(page);
}

async function expectOwed(page: Page, person: string, amount: string): Promise<void> {
  await page.goto('/rapporten/openstaande-posten');
  const advances = page.getByTestId('advances');
  await expect(advances).toContainText('Nog terug te betalen aan bestuursleden en vrijwilligers');
  await expect(advances.getByRole('row').filter({ hasText: person })).toContainText(amount);
  await expect(page.getByTestId('advances-total')).toHaveText(`EUR ${amount}`);
}

/** Pays back through the bank with the keyboard: S and then the number of the person. */
async function repay(page: Page, counterparty: string, person: string, owed: string, left: number): Promise<void> {
  await selectTransaction(page, counterparty);
  await expect(page.getByRole('button', { name: /^Terugbetaling voorschot/ })).toBeVisible();
  await noPrivate(page);
  // P does nothing here.
  await page.keyboard.press('p');
  await expect(page.getByTestId('partner-choice')).toHaveCount(0);
  await page.keyboard.press('s');
  const choice = page.getByTestId('advance-choice');
  await expect(choice).toBeFocused();
  await expect(choice.getByRole('button', { name: new RegExp(`^1 ${person}`) })).toContainText(`nog EUR ${owed}`);
  await page.keyboard.press('Escape');
  await expect(choice).toHaveCount(0);
  await page.keyboard.press('s');
  await page.keyboard.press('1');
  await expect(page.getByTestId('tx-row')).toHaveCount(left);
}

async function expectRulesWithoutPrivate(page: Page): Promise<void> {
  await page.goto('/bank/regels');
  await expect(page.getByLabel('Actie', { exact: true }).locator('option')).toHaveText(['Boeken op rekening']);
  await expect(page.getByLabel('Grootboekrekening').locator('option', { hasText: '1650' })).toHaveCount(0);
  await noPrivate(page);
}

async function expectResult(page: Page, revenue: string, expenses: string, result: string): Promise<void> {
  await page.goto('/rapporten');
  await noPrivate(page);
  await page.getByTestId('report-cards').getByRole('link', { name: /Staat van baten en lasten/ }).click();
  await expect(page).toHaveURL(/\/rapporten\/winst-verlies$/, { timeout: 20_000 });
  await page.goto(`/rapporten/winst-verlies?jaar=${YEAR}`);
  await expect(page).toHaveTitle(/Staat van baten en lasten/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Staat van baten en lasten, ${YEAR}`);
  await expect(page.getByTestId('pl-revenue')).toHaveText(revenue);
  await expect(page.getByTestId('pl-expenses')).toHaveText(expenses);
  await expect(page.getByTestId('pl-result')).toHaveText(result);
  await expect(page.getByTestId('pl-table')).toContainText('Totaal baten');
  await expect(page.getByTestId('pl-table')).toContainText('Totaal lasten');
  await expect(page.getByTestId('pl-table')).toContainText('Saldo van baten en lasten');
  await expect(page.getByRole('main')).not.toContainText(/winst|omzet|verlies/i, { useInnerText: true });
}

/** Moves an amount from the free equity to the reserves, which the year closing must leave alone. */
async function reserve(page: Page, amount: string): Promise<void> {
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-12-31`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Reserve onderhoud');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '0800 - Vrij vermogen' });
  await expect(page.getByLabel('Persoon regel 1')).toHaveCount(0);
  await page.getByLabel('Debet regel 1').fill(amount);
  await page.getByLabel('Rekening regel 2').selectOption({ label: '0810 - Bestemmingsreserves' });
  await page.getByLabel('Credit regel 2').fill(amount);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
}

async function closeYearAndCheck(page: Page, result: string, equity: string, reserves: string): Promise<void> {
  await page.getByTestId('close-year').click();
  await expect(page.getByTestId('year-status')).toContainText('vrije vermogen');
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('year-status')).toContainText(`Saldo van baten en lasten: ${result}, geboekt naar vrij vermogen.`);
  await noPrivate(page);
  await page.goto(`/rapporten/balans?datum=${YEAR}-12-31`);
  await expect(page.getByRole('row').filter({ hasText: 'Vrij vermogen' })).toContainText(equity);
  await expect(page.getByRole('row').filter({ hasText: 'Bestemmingsreserves' })).toContainText(reserves);
  await expect(page.getByTestId('balance-status')).toBeVisible();
  await noPrivate(page);
  await page.goto(`/rapporten/winst-verlies?jaar=${YEAR}`);
  const allocation = page.getByTestId('pl-allocation');
  await expect(allocation.getByRole('row').filter({ hasText: 'Vrij vermogen' })).toContainText(equity);
  await expect(allocation.getByRole('row').filter({ hasText: 'Bestemmingsreserves' })).toContainText(reserves);
  await expect(allocation.getByRole('row').filter({ hasText: 'Totaal' })).toContainText(result);
  await expect(allocation).not.toContainText('Nog niet bestemd');
  await expect(page.getByTestId('pl-allocation-direct')).toHaveCount(0);
}

async function expectAnnualDocuments(page: Page): Promise<void> {
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  const documents = page.getByTestId('annual-documents');
  await expect(documents).toContainText('Jaarstukken');
  await expect(documents).toContainText(`30-06-${YEAR + 1}`);
  await expect(documents).toContainText('algemene vergadering');
  await expect(documents).toContainText('vennootschapsbelasting');
  await noPrivate(page);
}

test('a stichting without VAT returns, from the first setup to closing the year', async ({ page }) => {
  // Many screens, which the dev server may still have to compile.
  test.setTimeout(300_000);
  await setUp(page, { withVat: false });

  await page.goto('/');
  await expect(page.getByTestId('dashboard')).toBeVisible();
  await noPrivate(page);
  await expectRulesWithoutPrivate(page);

  await importAndProcess(page, [
    { date: `${YEAR}-02-01`, amountCents: 50000, name: 'Gever', description: 'Gift' },
    { date: `${YEAR}-06-01`, amountCents: -12100, name: 'Joke Proef', description: 'Voorschot terug' },
  ]);
  // Money coming in cannot pay back an advance.
  await selectTransaction(page, 'Gever');
  await expect(page.getByRole('button', { name: /^Terugbetaling voorschot/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /priv[eé]/i })).toHaveCount(0);
  await page.keyboard.press('s');
  await expect(page.getByTestId('advance-choice')).toHaveCount(0);
  await bookDirect(page, '8210', 1);
  // Nobody is owed anything yet.
  await selectTransaction(page, 'Joke Proef');
  await page.getByRole('button', { name: /^Terugbetaling voorschot/ }).click();
  await expect(page.getByTestId('advance-choice')).toContainText('Aan niemand staat nog een bedrag open.');

  await advanceReceipt(page, 'Joke Proef', { withVat: false });
  await expectOwed(page, 'Joke Proef', '121,00');
  await page.goto(`/rapporten/balans?datum=${YEAR}-12-31`);
  await expect(page.getByRole('row').filter({ hasText: 'Terug te betalen voorgeschoten bedragen' })).toContainText('121,00');

  await page.goto('/bank/verwerken');
  await repay(page, 'Joke Proef', 'Joke Proef', '121,00', 0);
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.');
  await page.goto('/rapporten/openstaande-posten');
  await expect(page.getByTestId('advances')).toContainText('Niets openstaand.');
  await expect(page.getByTestId('advances-total')).toHaveText('EUR 0,00');

  await reserve(page, '100,00');
  await expectResult(page, 'EUR 500,00', 'EUR 121,00', 'EUR 379,00');
  await page.goto('/rapporten/export');
  await expect(page.getByRole('main')).toContainText('Staat van baten en lasten en de balans per 31 december.');
  await page.goto('/');
  await expect(page.getByTestId('company-notices')).toContainText('Jaarstukken');

  await expectAnnualDocuments(page);
  await closeYearAndCheck(page, 'EUR 379,00', '279,00', '100,00');
});

test('a vereniging with VAT returns, from the first setup to closing the year', async ({ page }) => {
  test.setTimeout(300_000);
  await setUp(page, { withVat: true });
  await expectRulesWithoutPrivate(page);

  await advanceReceipt(page, 'Kees Proef', { withVat: true });
  await expectOwed(page, 'Kees Proef', '121,00');

  // A memoriaal names the person on the account for advances.
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-05-20`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Kosten door Kees betaald');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '4750 - Kosten van activiteiten' });
  await page.getByLabel('Debet regel 1').fill('50,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '1650 - Terug te betalen voorgeschoten bedragen' });
  await page.getByLabel('Credit regel 2').fill('50,00');
  await expect(page.getByLabel('Verwijzing regel 2')).toHaveCount(0);
  await page.getByLabel('Persoon regel 2').selectOption({ label: 'Kees Proef' });
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(page.getByLabel('Persoon regel 2').locator('option:checked')).toHaveText('Kees Proef');
  await expect(page.getByLabel('Persoon regel 2')).toBeDisabled();
  await expectOwed(page, 'Kees Proef', '171,00');

  await importAndProcess(page, [
    { date: `${YEAR}-02-01`, amountCents: 100000, name: 'Lid', description: 'Contributie' },
    { date: `${YEAR}-06-01`, amountCents: -17100, name: 'Kees Proef', description: 'Voorschot terug' },
  ]);
  await selectTransaction(page, 'Lid');
  await bookDirect(page, '8200', 1, { withVat: true });
  await repay(page, 'Kees Proef', 'Kees Proef', '171,00', 0);
  await page.goto('/rapporten/openstaande-posten');
  await expect(page.getByTestId('advances')).toContainText('Niets openstaand.');

  await reserve(page, '200,00');
  await expectResult(page, 'EUR 1.000,00', 'EUR 150,00', 'EUR 850,00');
  await page.goto('/rapporten/export');
  await expect(page.getByRole('main')).toContainText('Staat van baten en lasten, balans per 31 december en de btw per kwartaal.');

  await expectAnnualDocuments(page);
  for (const quarter of [1, 2, 3, 4]) {
    await page.getByTestId(`close-quarter-${quarter}`).click();
    await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
    await expect(page.getByTestId(`quarter-status-${quarter}`)).toHaveText('Btw afgesloten', { timeout: 20_000 });
  }
  await closeYearAndCheck(page, 'EUR 850,00', '650,00', '200,00');
});
