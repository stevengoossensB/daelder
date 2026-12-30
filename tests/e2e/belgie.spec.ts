import { readFileSync } from 'node:fs';
import { type Page, expect, test } from '@playwright/test';
import { CARD_LINES, KBC_IBAN, OTHER_IBAN, codaFile, kbcCsv, pdfOf } from '../helpers/belgian-bank';
import { textPdf } from '../helpers/scans';
import { ublBytes } from '../helpers/ubl';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// A Belgian administration through the UI: the choice at the start, monthly VAT returns, an invoice in the
// VAT overview, closing the month, the file for Intervat and the client listing.

const YEAR = new Date().getFullYear() - 1;

async function bookInvoice(page: Page, date: string): Promise<void> {
  await page.goto('/verkoop/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByLabel('Factuurdatum').fill(date);
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('Aantal regel 1').fill('4');
  await page.getByLabel('Prijs regel 1').fill('100,00');
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByLabel('Omzetrekening regel 1').selectOption({ label: '700000 - Omzet' });
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
}

test('a Belgian company from the first setup to a closed month and its file for Intervat', async ({ page }) => {
  // Many screens in one test, which the dev server may still have to compile.
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');

  // The Netherlands is preselected; Belgium has its own legal forms and VAT choices, and no import of a Dutch audit file.
  const country = page.getByLabel('Land van je boekhouding');
  await expect(country).toHaveValue('NL');
  await country.selectOption({ label: 'België' });
  await expect(page.getByRole('radio', { name: 'Vennootschap' })).toBeChecked();
  for (const name of ['Maatschap', 'Vzw of stichting']) await expect(page.getByRole('radio', { name })).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'Ik gebruik de KOR' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Opslaan en oude boekhouding importeren' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'vrijstellingsregeling' }).check();
  await expect(page.getByTestId('vat-refused')).toContainText('in België nog niet zonder btw-aangifte');
  await expect(page.getByRole('button', { name: 'Naar mijn boekhouding' })).toBeDisabled();
  await page.getByRole('radio', { name: 'Ja, per maand' }).check();
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  // A Belgian customer with a VAT number, and an invoice above the threshold of the client listing.
  await page.goto('/contacten/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('9000');
  await page.getByLabel('Plaats', { exact: true }).fill('Gent');
  await page.getByLabel('Btw-nummer').fill('BE0876543270');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 20_000 });

  // The first draft asks the Belgian company details, and refuses an invalid enterprise number.
  await page.goto('/verkoop/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const details = page.getByTestId('seller-details');
  await expect(details.getByLabel('Ondernemingsnummer')).toBeVisible();
  await expect(details.getByLabel('KVK-nummer')).toHaveCount(0);
  await details.getByLabel('Ondernemingsnummer').fill('1234');
  await details.getByRole('button', { name: 'Gegevens opslaan' }).click();
  await expect(details.getByTestId('form-error')).toContainText('ondernemingsnummer');
  const values = { Ondernemingsnummer: '0999999922', 'Btw-nummer': 'BE0999999922', Adres: 'Teststraat 1', Postcode: '2000', Plaats: 'Antwerpen', IBAN: 'BE68539007547034', 'E-mailadres': 'info@example.test' };
  for (const [label, value] of Object.entries(values)) await details.getByLabel(label, { exact: true }).fill(value);
  await details.getByRole('button', { name: 'Gegevens opslaan' }).click();
  await expect(details).toHaveCount(0);
  await page.goto('/instellingen');
  for (const [label, value] of Object.entries(values)) await expect(page.getByLabel(label, { exact: true })).toHaveValue(value);
  await expect(page.getByLabel('Btw-aangifte').locator('option:checked')).toHaveText('Per maand');
  await expect(page.getByTestId('belgian-language-rule')).toContainText('Vlaanderen');
  await bookInvoice(page, `${YEAR}-01-15`);

  // The e-invoice of the final invoice.
  const [eInvoice] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'E-factuur downloaden' }).click()]);
  expect(eInvoice.suggestedFilename()).toBe(`factuur-${YEAR}-0001.xml`);
  expect(readFileSync(await eInvoice.path(), 'utf8')).toContain('<cbc:PayableAmount currencyID="EUR">484.00</cbc:PayableAmount>');

  // The VAT overview has grids instead of rubrics, with the lines behind them.
  await page.goto(`/rapporten/btw?jaar=${YEAR}&periode=m1`);
  await expect(page.getByTestId('grid-03')).toHaveText('EUR 400,00');
  await expect(page.getByTestId('grid-54')).toHaveText('EUR 84,00');
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 84,00');
  await page.getByTestId('grid-03').click();
  await expect(page.getByTestId('vat-drilldown').getByTestId('drill-line')).toHaveCount(1);

  // Close January; only then there is a file for Intervat.
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('period-payable-m1')).toHaveText('EUR 84,00');
  await expect(page.getByTestId('intervat-m1')).toHaveCount(0);
  await page.getByTestId('close-period-m1').click();
  await page.getByRole('button', { name: 'Ja, periode afsluiten' }).click();
  await expect(page.getByTestId('period-status-m1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('period-status-m2')).toHaveText('Open');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('intervat-m1').getByRole('button').first().click()]);
  expect(download.suggestedFilename()).toMatch(/\.xml$/);
  const xml = readFileSync(await download.path(), 'utf8');
  expect(xml).toContain('GridNumber="54">84.00<');

  await page.goto(`/rapporten/klantenlisting?jaar=${YEAR}`);
  await expect(page.getByTestId('listing-row')).toHaveCount(1);
  await expect(page.getByTestId('listing-row')).toContainText('EUR 400,00');
  await expect(page.getByTestId('client-listing')).toBeVisible();

  // The books of the year for the accountant.
  await page.goto('/rapporten/export');
  await page.waitForLoadState('networkidle');
  await page.locator('#export-workbook-year').selectOption(String(YEAR));
  const [workbook] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel downloaden' }).click()]);
  expect(workbook.suggestedFilename()).toBe(`daelder-boekhouding-${YEAR}.xlsx`);

  // Bank files of Belgian banks go straight in: a CODA file with two accounts, then the csv of the same period.
  await page.goto('/bank');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('import-area')).toContainText('CODA');
  const transactions = [{ date: `${YEAR}-02-05`, amountCents: 12_100, name: 'KLANT ALFA', iban: OTHER_IBAN }];
  const day = { number: 1, date: `${YEAR}-02-05`, previousDate: `${YEAR}-02-04`, openingCents: 100_000, transactions };
  await page.getByTestId('import-input').setInputFiles({ name: 'afschrift.cod', mimeType: 'application/octet-stream', buffer: Buffer.from(codaFile(day, { ...day, iban: OTHER_IBAN })) });
  await expect(page.getByTestId('import-result')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('count-new')).toHaveText(['1', '1']);
  await expect(page.getByTestId('bank-accounts')).toContainText(KBC_IBAN.slice(-4));
  await page.getByTestId('import-input').setInputFiles({ name: 'export.csv', mimeType: 'text/csv', buffer: Buffer.from(kbcCsv([{ openingCents: 100_000, transactions }])) });
  await expect(page.getByTestId('count-duplicate')).toHaveText(['1'], { timeout: 20_000 });
  // The round names the Belgian files, not the Dutch banks (BE85).
  await page.goto('/bank/bijwerken');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('import-area')).toContainText('CODA');
  await page.getByRole('button', { name: 'Hoe download ik dit?' }).first().click();
  await expect(page.getByTestId('bank-guide').first()).toContainText('Kies CODA of CAMT.053');
  await page.goto('/bank');
  await page.waitForLoadState('networkidle');
  // The card statement runs from the year before the bookkeeping starts: that part is skipped.
  await page.getByTestId('import-input').setInputFiles({ name: 'uitgavenstaat.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdfOf(CARD_LINES.map((l) => l.replace(/\/(202[56])/g, (_, y: string) => `/${Number(y) - 2026 + YEAR}`)))) });
  await expect(page.getByTestId('bank-accounts')).toContainText('Kredietkaart Belfius 1234', { timeout: 20_000 });
  await expect(page.getByTestId('count-new')).toHaveText(['2']);
});

test('a VAT correction with its document, and the VAT code for cars', async ({ page }) => {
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
  await page.getByRole('radio', { name: 'Ja, per maand' }).check();
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  // A draft with its document, until the user makes it final.
  await page.goto(`/rapporten/btw?jaar=${YEAR}&periode=m2`);
  await page.getByRole('button', { name: 'Btw-regularisatie' }).click();
  await expect(page).toHaveURL(/\/rapporten\/btw\/regularisatie$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Datum').fill(`${YEAR}-02-10`);
  await page.getByLabel('Btw-bedrag').fill('12,34');
  await page.getByLabel('Reden').fill('Vergissing in de vorige aangifte');
  await page.getByLabel('Bewijsstuk (optioneel)').setInputFiles({ name: 'brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdfOf(['Voorbeeldbrief'])) });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  // Without an account it is refused, and what was typed stays.
  await expect(page.getByTestId('correction-form')).toContainText('Kies een tegenrekening', { timeout: 20_000 });
  await expect(page.getByLabel('Reden')).toHaveValue('Vergissing in de vorige aangifte');
  await page.getByLabel('Tegenrekening').selectOption({ label: '612300 - Software en abonnementen' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Btw-code regel 1').locator('option:checked')).toContainText('Rooster 61');
  const document = await page.request.get((await page.getByTestId('entry-document').getAttribute('href'))!);
  expect([document.status(), document.headers()['content-type']]).toEqual([200, 'application/pdf']);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  await page.goto(`/rapporten/btw?jaar=${YEAR}&periode=m2`);
  await expect(page.getByTestId('grid-61')).toHaveText('EUR 12,34');
  await page.getByTestId('grid-61').press('Enter');
  await expect(page.getByTestId('vat-drilldown').getByTestId('drill-line')).toContainText('Vergissing in de vorige aangifte');

  // An electronic invoice fills the draft without AI; without a pdf there is a link to the file.
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('upload-input').setInputFiles({ name: 'peppol.xml', mimeType: 'text/xml', buffer: Buffer.from(ublBytes({ issueDate: `${YEAR}-02-10`, buyer: { name: administration } })) });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible();
  await expect(page.getByTestId('document-preview')).toContainText('E-factuur zonder pdf');

  // Several files wait for a reading with a limit; the mock has no known price, so the limit is a number of documents.
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('upload-input').setInputFiles(['a', 'b'].map((n) => ({ name: `stapel-${n}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(textPdf([`Stapel ${n} ${administration}`])) })));
  await expect(page.getByTestId('batch-estimate')).toContainText('2 stukken wachten', { timeout: 30_000 });
  await page.getByLabel('Hoogstens met AI lezen (stukken)').fill('1');
  await page.getByRole('button', { name: 'Lezen', exact: true }).click();
  await expect(page.getByTestId('batch-summary')).toContainText('1 stuk met AI gelezen. Gestopt.', { timeout: 30_000 });
  await expect(page.getByTestId('batch-result')).toHaveCount(2);
  await expect(page.getByTestId('batch-result').nth(1)).toHaveAttribute('data-outcome', 'waiting');
  await expect(page.getByTestId('batch-estimate')).toContainText('1 stuk wacht');

  // The flat rate for cars is the owner's choice.
  await page.goto('/instellingen');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Btw-aftrek voor auto’s').selectOption({ label: 'I21A35 - Aankoop 21%, btw 35% aftrekbaar (auto, forfait)' });
  await expect(page.getByTestId('car-vat-flat-rate')).toBeVisible();
  await page.getByRole('button', { name: 'Btw-aftrek opslaan' }).click();
  await expect(page.getByTestId('car-vat-form')).toContainText('opgeslagen', { timeout: 20_000 });
  await page.reload();
  await expect(page.getByLabel('Btw-aftrek voor auto’s').locator('option:checked')).toContainText('I21A35');
});
