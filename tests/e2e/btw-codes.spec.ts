import { type Page, expect, test } from './test';
import { expectNoSidewaysScroll, invite, invitedPerson, joinWithNewPasskey, newOwner, newPerson } from './access';
import { bookInvoice, draftInvoice, prepareInvoicing } from './bookkeeping';
import { ownerQuery } from './helpers';

// Instellingen > Btw-codes: making, changing and archiving a VAT code, and what that does to an invoice (B239).

const YEAR = new Date().getFullYear();

const row = (page: Page, code: string) => page.getByTestId('vat-code').filter({ has: page.getByRole('cell', { name: code, exact: true }) });
/** The row that is being edited has its fields instead of its cells. */
const editForm = (page: Page, code: string) => page.getByRole('form', { name: `Btw-code ${code} wijzigen` });

async function openCodes(page: Page): Promise<void> {
  await page.goto('/instellingen/btw-codes');
  // A click before the page is active does nothing.
  await page.waitForLoadState('networkidle');
}

test('a VAT code is made, chosen on an invoice line, changed and archived', async ({ page }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await prepareInvoicing(page);
  await page.goto('/instellingen');
  await page.getByRole('button', { name: 'Btw-codes' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Btw-codes' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('vat-code')).toHaveCount(14);
  await expect(row(page, 'V21')).toContainText('21%');
  await expect(row(page, 'IEUD')).toContainText('4b en 5b');
  await page.waitForLoadState('networkidle');

  // The choices follow the direction, and a refusal is next to the form.
  const form = page.getByTestId('new-vat-code');
  await form.getByLabel('Soort').selectOption({ label: 'Inkoop' });
  await expect(form.getByLabel('Btw', { exact: true }).locator('option')).toHaveText(['Btw aftrekken', 'Btw naar jou verlegd', 'Geen btw aftrekken']);
  await expect(form.getByLabel('Tekst op de factuur')).toHaveCount(0);
  await form.getByLabel('Soort').selectOption({ label: 'Verkoop' });
  await form.getByLabel('Btw', { exact: true }).selectOption({ label: 'Geen btw berekenen' });
  await expect(form.getByLabel('Tarief (%)')).toHaveCount(0);
  await form.getByLabel('Rubriek').selectOption('3b');
  await expect(form.getByRole('checkbox')).toBeChecked();
  await expect(form.getByRole('checkbox')).toBeDisabled();
  await expect(form.getByLabel('Tekst op de factuur')).toHaveValue('Btw verlegd');
  await form.getByLabel('Code').fill('sport');
  await form.getByLabel('Naam').fill('Sportles');
  await form.getByLabel('Tekst op de factuur').fill('');
  await form.getByRole('button', { name: 'Btw-code toevoegen' }).click();
  await expect(form.getByTestId('form-error')).toContainText('De wet vraagt dan de woorden "btw verlegd" op de factuur');

  await form.getByLabel('Btw', { exact: true }).selectOption({ label: 'Btw berekenen' });
  await form.getByLabel('Rubriek').selectOption('1b');
  await form.getByLabel('Tarief (%)').fill('9,125');
  await form.getByRole('button', { name: 'Btw-code toevoegen' }).click();
  await expect(form.getByTestId('form-error')).toContainText('Geen geldig tarief');
  await form.getByLabel('Tarief (%)').fill('9,5');
  await form.getByRole('checkbox').uncheck();
  await form.getByRole('button', { name: 'Btw-code toevoegen' }).click();
  await expect(form.getByTestId('form-success')).toHaveText('Btw-code SPORT toegevoegd.');
  await expect(row(page, 'SPORT')).toContainText('9,5%');
  await expect(row(page, 'SPORT')).toContainText('1b');

  // The same code again
  await form.getByLabel('Code').fill('SPORT');
  await form.getByLabel('Naam').fill('Nog een');
  await form.getByLabel('Tarief (%)').fill('9');
  await form.getByRole('button', { name: 'Btw-code toevoegen' }).click();
  await expect(form.getByTestId('form-error')).toContainText('Er is al een btw-code met deze code');

  // On an invoice line
  const invoice = await draftInvoice(page, `${YEAR}-02-01`);
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'SPORT - Sportles' });
  await expect(page.getByTestId('total-vat')).toHaveText('EUR 19,00');
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');

  // As the code of a product and of a customer
  await page.goto('/producten/nieuw');
  await page.getByLabel('Naam', { exact: true }).fill('Les');
  await page.getByLabel('Prijs (EUR)').fill('50,00');
  await page.getByLabel('Btw-code').selectOption({ label: 'SPORT - Sportles' });
  await page.getByRole('button', { name: 'Product aanmaken' }).click();
  await expect(page).toHaveURL(/\/producten$/);
  await ownerQuery(`update contacts c set default_sales_vat_code_id = v.id from vat_codes v join administrations a on a.id = v.administration_id where c.administration_id = a.id and v.code = 'SPORT' and a.name = $1`, [administration]);

  // The text and, as long as nothing is booked with it, the rate
  await openCodes(page);
  await page.getByRole('button', { name: 'SPORT wijzigen' }).click();
  await editForm(page, 'SPORT').getByLabel('Tekst op de factuur').fill('Sportbeoefening');
  await editForm(page, 'SPORT').getByLabel('Tarief (%)').fill('9');
  await editForm(page, 'SPORT').getByRole('button', { name: 'Opslaan' }).click();
  await expect(row(page, 'SPORT')).toContainText('Op de factuur: Sportbeoefening');
  await expect(row(page, 'SPORT')).toContainText('9%');

  // Archived: gone from the list and from new lines, but the draft that has it keeps it, with its VAT.
  await page.getByRole('button', { name: 'SPORT archiveren' }).click();
  await expect(page.getByText('Btw-code SPORT is gearchiveerd.', { exact: false })).toBeVisible();
  await expect(row(page, 'SPORT')).toHaveCount(0);
  await page.goto(`/verkoop/${invoice}`);
  await expect(page.getByLabel('Btw-code regel 1').locator('option:checked')).toHaveText('SPORT - Sportles (gearchiveerd)');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 218,00');
  // The next line starts with a code that can still be chosen.
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByLabel('Btw-code regel 2').locator('option:checked')).not.toContainText('SPORT');
  await expect(page.getByLabel('Btw-code regel 2').locator('option', { hasText: 'SPORT' })).toHaveCount(0);
  await page.goto('/producten/nieuw');
  await expect(page.getByLabel('Btw-code').locator('option', { hasText: 'SPORT' })).toHaveCount(0);
  await page.goto('/producten');
  await page.getByRole('link', { name: 'Les' }).click();
  await expect(page.getByLabel('Btw-code').locator('option:checked')).toHaveText('SPORT - Sportles (gearchiveerd)');
  await page.goto('/contacten');
  await page.getByRole('link', { name: 'Klant BV' }).click();
  await expect(page.getByLabel('Standaard btw-code verkoop').locator('option:checked')).toHaveText('SPORT - Sportles (gearchiveerd)');

  // Shown on request, and brought back
  await openCodes(page);
  await page.getByRole('button', { name: 'Toon gearchiveerde codes' }).click();
  await expect(row(page, 'SPORT')).toContainText('Gearchiveerd', { timeout: 20_000 });
  await page.getByRole('button', { name: 'SPORT herstellen' }).click();
  await expect(row(page, 'SPORT')).not.toContainText('Gearchiveerd');
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoSidewaysScroll(page);
  await page.getByRole('button', { name: 'SPORT wijzigen' }).click();
  await expect(editForm(page, 'SPORT')).toBeVisible();
  await expectNoSidewaysScroll(page);
});

test('the rate of a used code is fixed, and the screen says what to do instead', async ({ page }) => {
  test.slow();
  await newOwner(page);
  await prepareInvoicing(page);
  await bookInvoice(page, `${YEAR}-02-01`);
  await openCodes(page);
  await page.getByRole('button', { name: 'V21 wijzigen' }).click();
  await editForm(page, 'V21').getByLabel('Tarief (%)').fill('22');
  await editForm(page, 'V21').getByRole('button', { name: 'Opslaan' }).click();
  await expect(editForm(page, 'V21').getByTestId('form-error')).toContainText('Maak een nieuwe btw-code met het andere tarief en archiveer deze.');
  await editForm(page, 'V21').getByRole('button', { name: 'Annuleren' }).click();
  await expect(row(page, 'V21')).toContainText('21%');
});

test('an old own code for reverse charge gets its text, and then the invoice can be made final', async ({ page }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await prepareInvoicing(page);
  // From before the rule that such a code needs its text (B235).
  await ownerQuery(
    `insert into vat_codes (administration_id, code, name, direction, rate_bps, mechanism, base_rubric, period_basis) select id, 'OUDEU', 'Oude EU-code', 'sales', 0, 'none', '3b', 'delivery_date' from administrations where name = $1`,
    [administration],
  );
  await ownerQuery(`update contacts c set country_code = 'DE', vat_id = 'DE123456789' from administrations a where a.id = c.administration_id and a.name = $1`, [administration]);
  const invoice = await draftInvoice(page, `${YEAR}-02-01`);
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'OUDEU - Oude EU-code' });
  await page.getByLabel('Leverdatum').fill(`${YEAR}-02-01`);
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  const finalize = async () => {
    await page.getByRole('button', { name: 'Definitief maken' }).click();
    await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  };
  await finalize();
  await expect(page.getByTestId('form-error')).toContainText('Bij btw-code OUDEU is de btw verlegd, maar de tekst van die code zegt dat niet.', { timeout: 20_000 });

  await openCodes(page);
  await expect(row(page, 'OUDEU')).toContainText('ontbreekt');
  await page.getByRole('button', { name: 'OUDEU wijzigen' }).click();
  await editForm(page, 'OUDEU').getByLabel('Tekst op de factuur').fill('Btw verlegd');
  await editForm(page, 'OUDEU').getByRole('button', { name: 'Opslaan' }).click();
  await expect(row(page, 'OUDEU')).toContainText('Op de factuur: Btw verlegd');
  await expect(row(page, 'OUDEU')).not.toContainText('ontbreekt');

  await page.goto(`/verkoop/${invoice}`);
  await page.waitForLoadState('networkidle');
  await finalize();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });

  // It cannot be emptied again.
  await openCodes(page);
  await page.getByRole('button', { name: 'OUDEU wijzigen' }).click();
  await editForm(page, 'OUDEU').getByLabel('Tekst op de factuur').fill('');
  await editForm(page, 'OUDEU').getByRole('button', { name: 'Opslaan' }).click();
  await expect(editForm(page, 'OUDEU').getByTestId('form-error')).toContainText('maar niet leegmaken');
});

test('a role that may not change VAT codes sees the list and no buttons', async ({ page, browser }) => {
  test.slow();
  const { administration } = await newOwner(page);
  const person = await invite(page, invitedPerson('Late Lezer'), 'Klaarzetten');
  const other = await newPerson(browser);
  await joinWithNewPasskey(other, person.path, administration);
  await other.goto('/instellingen');
  await other.getByRole('button', { name: 'Btw-codes' }).click();
  await expect(other.getByTestId('vat-code')).toHaveCount(14, { timeout: 20_000 });
  await expect(other.getByTestId('new-vat-code')).toHaveCount(0);
  await expect(other.getByRole('button', { name: /wijzigen|archiveren|toevoegen/i })).toHaveCount(0);
  await expect(other.getByRole('button', { name: 'Toon gearchiveerde codes' })).toBeVisible();
  await other.context().close();
});
