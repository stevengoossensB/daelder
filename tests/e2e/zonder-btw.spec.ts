import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from './test';
import { ingCsv } from '../helpers/bank';
import { miniXaf } from '../helpers/mini-xaf';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// An administration without VAT returns (phase 10), from the first setup to closing the year. VAT on a purchase is
// part of the costs, invoices have no VAT, and VAT codes, the VAT report and the quarters are nowhere. Invented data.

const YEAR = new Date().getFullYear() - 1;
const ID = '[0-9a-f-]{36}';

/** A minimal valid pdf with a random comment, so every upload is a new document. */
const pdf = () =>
  Buffer.from(
    `%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R /Size 4 >>\n%%EOF\n`,
    'latin1',
  );

async function upload(page: Page): Promise<string> {
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf() });
  await expect(page).toHaveURL(new RegExp(`/inkoop/${ID}$`), { timeout: 30_000 });
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible();
  return page.url().split('/').pop()!;
}

/**
 * No VAT codes, report or quarters on the page that is shown. The default allows the word itself, because some
 * accounts of the chart have it in their name ("Te vorderen btw") and those are still listed.
 * The placeholders {kwartaal} and {vorig_kwartaal} are about the period that is invoiced, not about VAT.
 */
async function expectNoVat(page: Page, pattern = /btw-code|(?<!Afrondingsverschillen )btw-aangifte|btw-overzicht|btw-bedrag|excl\. btw|(?<![{_])kwartaal/i): Promise<void> {
  await expect(page.getByRole('main')).not.toContainText(pattern);
  await expect(page.getByRole('link', { name: 'Btw-overzicht' })).toHaveCount(0);
  await expect(page.getByLabel(/btw-code/i)).toHaveCount(0);
}

test('an administration without VAT returns, from the first setup to closing the year', async ({ page }) => {
  // Every screen of the app once: more than the default 30 s while the dev server still compiles them.
  test.setTimeout(180_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });

  // The first setup: no VAT returns.
  await expect(page.getByRole('radio', { name: 'Ja, per kwartaal' })).toBeChecked();
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await expect(page.getByText('Deze keuze ligt vast na de eerste boeking.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  // Dashboard and reports: no VAT, no quarters
  await expect(page.getByTestId('dashboard')).toBeVisible();
  await expect(page.getByTestId('card-vat')).toHaveCount(0);
  await expectNoVat(page, /btw|kwartaal/i);
  await page.goto('/rapporten');
  await expect(page.getByTestId('report-cards')).toContainText('Status per boekjaar');
  await expectNoVat(page, /btw|kwartaal/i);
  await page.goto('/rapporten/btw');
  await expect(page.getByTestId('no-vat-returns')).toContainText('doet geen btw-aangifte');
  await page.goto('/instellingen');
  await expect(page.getByRole('button', { name: 'Grootboekschema' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Btw-codes' })).toHaveCount(0);
  await page.goto('/instellingen/btw-codes');
  await expect(page.getByTestId('no-vat-returns')).toContainText('er zijn geen btw-codes');
  await expect(page.getByTestId('vat-codes')).toHaveCount(0);
  await expect(page.getByTestId('new-vat-code')).toHaveCount(0);

  // A product and a customer without a VAT code
  await page.goto('/producten/nieuw');
  await expect(page.getByLabel('Prijs (EUR)')).toBeVisible();
  await expectNoVat(page);
  await page.getByLabel('Naam', { exact: true }).fill('Advies');
  await page.getByLabel('Prijs (EUR)').fill('250,00');
  await page.getByRole('button', { name: 'Product aanmaken' }).click();
  await expect(page).toHaveURL(/\/producten$/);

  await page.goto('/contacten/nieuw');
  await expect(page.getByLabel('Btw-id')).toBeVisible();
  await expect(page.getByLabel(/btw-code/i)).toHaveCount(0);
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('5678 CD');
  await page.getByLabel('Plaats', { exact: true }).fill('Amsterdam');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);

  // A final invoice of 2 x EUR 250,00
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-02-10`);
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(new RegExp(`/verkoop/${ID}$`));
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Product regel 1').selectOption({ label: 'Advies' });
  await page.getByLabel('Aantal regel 1').fill('2');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 500,00');
  await expect(page.getByTestId('total-vat')).toHaveCount(0);
  await expectNoVat(page);
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  // The first invoice asks for the company details, without a btw-id.
  const details = page.getByTestId('seller-details');
  await expect(details.getByLabel('Btw-id')).toHaveCount(0);
  const company = { 'KVK-nummer': '12345678', Adres: 'Teststraat 1', Postcode: '1234 AB', Plaats: 'Utrecht' };
  for (const [label, value] of Object.entries(company)) await details.getByLabel(label, { exact: true }).fill(value);
  await details.getByRole('button', { name: 'Gegevens opslaan' }).click();
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
  const invoiceNumber = (await page.getByTestId('invoice-number').textContent())!;
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 500,00');
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line')).toHaveCount(2);
  await expect(page.getByRole('main')).not.toContainText(/btw|rubriek/i);

  // A receipt from the mocked extraction: the amount includes the VAT, which goes to the costs.
  const first = await upload(page);
  await expect(page.getByLabel('Bedrag incl. btw regel 1')).toHaveValue('121,00');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 121,00');
  await expect(page.getByTestId('total-vat')).toHaveCount(0);
  await expect(page.getByLabel(/btw-code|btw-bedrag/i)).toHaveCount(0);
  await expect(page.getByTestId('warnings')).toHaveCount(0);
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-03-02`);
  await page.getByLabel('Vervaldatum').fill(`${YEAR}-03-16`);
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line')).toHaveCount(2);
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line').filter({ hasText: 'Hosting en domeinen' })).toContainText('EUR 121,00');
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 121,00');
  await expectNoVat(page, /Te vorderen btw|Subtotaal|Rubriek|kwartaal/i);

  // A supplier in another EU country: the app warns that a separate return may be needed.
  const second = await upload(page);
  await page.getByRole('button', { name: 'Leverancier aanmaken' }).click();
  await page.getByLabel('Naam leverancier').fill('Beispiel GmbH');
  await page.getByLabel('Btw-id leverancier').fill('');
  await page.getByLabel('KVK-nummer leverancier').fill('');
  await page.getByLabel('Land leverancier').fill('DE');
  await page.getByLabel('Factuurnummer').fill('BG-7');
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-04-02`);
  await page.getByLabel('Vervaldatum').fill(`${YEAR}-04-16`);
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await expect(page.getByTestId('warnings')).toContainText('EUR 10.000');
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('warnings')).toContainText('EUR 10.000');
  expect(second).not.toBe(first);

  // Bank: import, match the invoice and both receipts, and book the bank costs directly
  const csv = ingCsv('NL61TEST0009999999', [
    { date: `${YEAR}-05-01`, amountCents: 50000, name: 'Klant BV', iban: 'NL91TEST0000000099', description: `Betaling factuur ${invoiceNumber}` },
    { date: `${YEAR}-05-02`, amountCents: -12100, name: 'Voorbeeld Hosting B.V.', iban: 'NL91ABNA0417164300', description: 'VH-2026-0042' },
    { date: `${YEAR}-05-03`, amountCents: -12100, name: 'Beispiel GmbH', iban: 'DE89370400440532013000', description: 'BG-7' },
    { date: `${YEAR}-05-04`, amountCents: -1250, name: 'ING', description: 'Kosten zakelijk betalingsverkeer' },
  ]);
  await page.goto('/bank');
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('4', { timeout: 20_000 });
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(4);
  await expect(page.getByTestId('tx-detail').getByRole('button', { name: 'Direct boeken D' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Btw-betaling/ })).toHaveCount(0);
  await expectNoVat(page);
  // The b key of the VAT payment does nothing.
  await page.keyboard.press('b');
  for (const [number, left] of [[invoiceNumber, 3], ['VH-2026-0042', 2], ['BG-7', 1]] as const) {
    await page.getByTestId('suggestion').filter({ hasText: number }).click();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tx-row')).toHaveCount(left);
  }
  await expect(page.getByTestId('tx-counterparty')).toHaveText('ING');
  await page.keyboard.press('d');
  await expect(page.getByTestId('direct-form')).toBeVisible();
  await expect(page.getByLabel(/btw-code/i)).toHaveCount(0);
  // Without a VAT code, Enter on the account books at once.
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).fill('Bankkosten');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).press('Enter');
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.');

  await page.goto('/bank/regels');
  await expect(page.getByTestId('rule-form')).toBeVisible();
  await expectNoVat(page);
  await page.goto('/memoriaal/nieuw');
  await expect(page.getByTestId('entry-form')).toBeVisible();
  await expectNoVat(page);

  // Costs including VAT: 2 x 121,00 + 12,50
  await page.goto(`/rapporten/winst-verlies?jaar=${YEAR}`);
  await expect(page.getByTestId('pl-revenue')).toHaveText('EUR 500,00');
  await expect(page.getByTestId('pl-expenses')).toHaveText('EUR 254,50');
  await expect(page.getByTestId('pl-result')).toHaveText('EUR 245,50');
  await page.goto('/rapporten/journaal');
  await expect(page.getByTestId('journal-list')).toContainText('Hosting en domeinen');
  await expectNoVat(page);

  // Only the year is closed; there are no quarters.
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('year-status')).toBeVisible();
  await expect(page.getByTestId('period-quarters')).toHaveCount(0);
  await expectNoVat(page, /btw|kwartaal/i);
  await page.getByTestId('close-year').click();
  await expect(page.getByTestId('close-year-confirm')).not.toContainText(/btw|kwartaal/i);
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });

  // After the bookings the choice is fixed.
  await page.goto('/instellingen');
  await expect(page.getByLabel('Btw-aangifte')).toHaveValue('none');
  await expect(page.getByLabel('Btw-aangifte')).toBeDisabled();

  const rows = await ownerQuery<{ n: string }>(
    'select count(*)::text as n from journal_lines where vat_rubric is not null and administration_id = (select id from administrations where name = $1)',
    [administration],
  );
  expect(Number(rows[0]!.n)).toBe(0);
});

test('the choice can change at Instellingen until the first booking, and an auditfile needs no VAT mapping', async ({ page }) => {
  test.setTimeout(120_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  // A product with VAT, from before the change
  await page.goto('/producten/nieuw');
  await page.getByLabel('Naam', { exact: true }).fill('Workshop');
  await page.getByLabel('Prijs (EUR)').fill('100,00');
  const codes = page.getByLabel('Btw-code');
  await codes.selectOption((await codes.locator('option', { hasText: /^V21 / }).getAttribute('value'))!);
  await page.getByRole('button', { name: 'Product aanmaken' }).click();
  await expect(page).toHaveURL(/\/producten$/);

  await page.goto('/instellingen');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Btw-aangifte').selectOption({ label: 'Geen btw-aangifte' });
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Btw-aangifte')).toHaveValue('none');
  await expect(page.getByLabel('Btw-aangifte')).toBeEnabled();

  // Its form has no VAT code any more, and still saves
  await page.goto('/producten');
  await page.getByRole('link', { name: 'Workshop' }).click();
  await expect(page.getByLabel('Prijs (EUR)')).toHaveValue('100,00');
  await expect(page.getByLabel('Btw-code')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Prijs (EUR)').fill('110,00');
  await page.getByRole('button', { name: 'Product opslaan' }).click();
  await expect.poll(async () => (await ownerQuery<{ cents: string; code: string }>(
    'select p.unit_price_cents::text as cents, v.code from products p join vat_codes v on v.id = p.vat_code_id where p.administration_id = (select id from administrations where name = $1)', [administration]))[0],
  ).toEqual({ cents: '11000', code: 'V21' });

  // An auditfile without VAT: nothing to map but the accounts
  await page.goto('/instellingen/import');
  const file = miniXaf({ year: YEAR, txs: [{ date: `${YEAR}-02-01`, lines: [['4000', 12100], ['1600', -12100]] }] });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Auditfile (.xaf)').setInputFiles({ name: 'oud.xaf', mimeType: 'application/xml', buffer: Buffer.from(file) });
  await expect(page.getByTestId('import-preview')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('vat-mapping')).toHaveCount(0);
  await page.getByTestId('starts-at-zero').check();
  await page.getByTestId('import-confirm').click();
  await page.getByRole('button', { name: 'Ja, importeren' }).click();
  await expect(page.getByTestId('import-result')).toContainText('Import voltooid', { timeout: 60_000 });

  await page.goto('/rapporten/export');
  await expectNoVat(page, /btw|kwartaal/i);
  await page.goto('/instellingen');
  await expect(page.getByLabel('Btw-aangifte')).toBeDisabled();
});
