import { type Page, expect, test } from './test';
import { FIXTURE_IBAN, ingCsv } from '../helpers/bank';
import { pdfBytes } from '../helpers/purchases';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// PLAN.md fase 27, punt 9 (B238): the contract, letter or calculation behind a booking. Invented data only.

const YEAR = new Date().getFullYear() - 1;
const pdf = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(pdfBytes()) });

async function signUp(page: Page): Promise<void> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
}

/** The files that are shown. */
const shown = (page: Page) => page.getByTestId('entry-document').getByRole('link');

async function expectOpens(page: Page, name: string) {
  const res = await page.request.get((await page.getByRole('link', { name }).getAttribute('href'))!);
  expect([res.status(), res.headers()['content-type'], res.headers()['content-disposition']]).toEqual([200, 'application/pdf', expect.stringMatching(/^inline/)]);
}

test('a document with a memoriaal goes with the draft, and stays once it is posted', async ({ page }) => {
  await signUp(page);
  await page.goto('/memoriaal/nieuw');
  await expect(page.getByText('voeg je toe zodra het concept is opgeslagen')).toBeVisible();
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-05-01`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Correctie privestorting');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '0500 - Eigen vermogen' });
  await page.getByLabel('Debet regel 1').fill('50,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '0510 - Privéstortingen' });
  await page.getByLabel('Credit regel 2').fill('50,00');
  await page.getByRole('button', { name: 'Concept opslaan' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });

  // What was typed and not saved yet stays there.
  await page.getByLabel('Omschrijving', { exact: true }).fill('Correctie volgens contract');
  await page.getByTestId('entry-document-input').setInputFiles(pdf('verkeerd.pdf'));
  await expect(shown(page)).toHaveText(['verkeerd.pdf']);
  await expect(page.getByLabel('Omschrijving', { exact: true })).toHaveValue('Correctie volgens contract');
  await page.getByRole('button', { name: 'verkeerd.pdf weghalen' }).click();
  await page.getByRole('button', { name: 'Ja, weghalen' }).click();
  await expect(shown(page)).toHaveCount(0);
  await page.getByTestId('entry-document-input').setInputFiles(pdf('contract.pdf'));
  await expect(shown(page)).toHaveText(['contract.pdf']);
  await expectOpens(page, 'contract.pdf');
  await page.getByTestId('entry-document-input').setInputFiles({ name: 'brief.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('geen pdf, geen foto') });
  await expect(page.getByTestId('entry-documents').getByTestId('form-error')).toContainText('een pdf, een foto');

  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  await expect(shown(page)).toHaveText(['contract.pdf']);
  await expect(page.getByRole('button', { name: 'contract.pdf weghalen' })).toHaveCount(0);
  await expect(page.getByTestId('entry-documents')).toContainText('wat je toevoegt blijft erbij');
  await page.getByTestId('entry-document-input').setInputFiles(pdf('besluit.pdf'));
  await expect(shown(page)).toHaveText(['contract.pdf', 'besluit.pdf']);
});

test('a document with a bank transaction goes along to Verwerkt, and stays there', async ({ page }) => {
  await signUp(page);
  const csv = ingCsv(FIXTURE_IBAN, [
    { date: `${YEAR}-03-05`, amountCents: -1000, name: 'Verhuurder Voorbeeld' },
    { date: `${YEAR}-03-06`, amountCents: -2000, name: 'Ander Voorbeeld' },
  ]);
  await page.goto('/bank/bijwerken');
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('2', { timeout: 30_000 });
  await page.goto('/bank/verwerken');
  await expect(page.getByTestId('tx-counterparty')).toHaveText('Verhuurder Voorbeeld');

  await page.getByTestId('entry-document-input').setInputFiles(pdf('huurcontract.pdf'));
  await expect(shown(page)).toHaveText(['huurcontract.pdf']);
  await expect(page.getByRole('button', { name: 'huurcontract.pdf weghalen' })).toBeVisible();
  // Of this transaction only, and the keys still work.
  await page.keyboard.press('j');
  await expect(page.getByTestId('tx-counterparty')).toHaveText('Ander Voorbeeld');
  await expect(shown(page)).toHaveCount(0);
  await page.keyboard.press('k');
  await expect(shown(page)).toHaveText(['huurcontract.pdf']);

  await page.keyboard.press('d');
  await page.keyboard.type('4100');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-row')).toHaveCount(1);

  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible();
  await expect(shown(page)).toHaveText(['huurcontract.pdf']);
  await expect(page.getByRole('button', { name: /weghalen/ })).toHaveCount(0);
  await expectOpens(page, 'huurcontract.pdf');
  await page.getByTestId('entry-document-input').setInputFiles(pdf('brief.pdf'));
  await expect(shown(page)).toHaveText(['huurcontract.pdf', 'brief.pdf']);

  // On a phone it fits.
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
