import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from './test';
import { ingCsv } from '../helpers/bank';
import { ublBytes } from '../helpers/ubl';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// The end of a Belgian year through the UI: an asset with its depreciation, an invoice spread over two years
// and the yearly check with an explanation.

const YEAR = new Date().getFullYear() - 1;

async function belgianAdministration(page: Page, start = YEAR): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Land van je boekhouding').selectOption({ label: 'België' });
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill(`${start}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
  return administration;
}

test('an asset, an invoice over two years and the yearly check', async ({ page }) => {
  test.slow();
  const administration = await belgianAdministration(page);

  // An asset from the previous bookkeeping, and the depreciation of the year as a draft.
  await page.getByRole('navigation').first().getByRole('link', { name: 'Rapporten' }).click();
  await page.getByRole('main').getByRole('link', { name: /^Jaareinde/ }).click();
  await page.getByRole('main').getByRole('link', { name: /^Activaregister/ }).click();
  await page.getByRole('button', { name: 'Activum toevoegen' }).click();
  await expect(page).toHaveURL(/\/activa\/nieuw$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Naam').fill('Server');
  await page.getByLabel('Aanschafwaarde').fill('3.000,00');
  await page.getByLabel('In gebruik vanaf').fill(`${YEAR}-07-01`);
  await page.getByLabel('Gebruiksduur in jaren').fill('3');
  await page.getByRole('button', { name: 'Toevoegen' }).click();
  // Without an account it is refused, and what was typed stays.
  await expect(page.getByTestId('asset-form').getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel('Naam')).toHaveValue('Server');
  await page.getByLabel('Rekening (alleen zonder inkoopstuk)').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(page.getByTestId('asset')).toContainText('Server', { timeout: 20_000 });
  await page.goto(`/rapporten/jaareinde/activa?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: `Concept voor ${YEAR} maken` }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });

  // An invoice of December that partly belongs to the next year.
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('upload-input').setInputFiles({ name: 'polis.xml', mimeType: 'text/xml', buffer: Buffer.from(ublBytes({ issueDate: `${YEAR}-12-01`, buyer: { name: administration } })) });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '612300 Software en abonnementen' });
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await page.getByRole('link', { name: 'Over twee jaren verdelen' }).click({ timeout: 20_000 });
  await expect(page).toHaveURL(/overlopend\/nieuw/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Bedrag voor dat jaar').fill('60,00');
  await page.getByRole('button', { name: 'Beide concepten maken' }).click();
  await expect(page.getByTestId('accrual')).toContainText('EUR 60,00', { timeout: 20_000 });

  // The yearly check names the drafts; making them final solves it.
  await page.goto(`/rapporten/jaarcontrole?jaar=${YEAR}`);
  await expect(page.getByTestId('step-year_end')).toContainText('1 verdeling over twee jaren');
  await page.goto(`/rapporten/jaareinde/overlopend?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Beide definitief maken' }).click();
  await expect(page.getByTestId('accrual')).toContainText('Geboekt', { timeout: 20_000 });
  await page.goto(`/rapporten/jaarcontrole?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');

  // The account of the server is empty in the ledger: explained, with a name.
  const finding = page.getByTestId('finding').filter({ hasText: 'register' });
  await finding.getByText('Dit klopt').click();
  await finding.getByLabel('Waarom klopt het?').fill('Beginbalans volgt nog');
  await finding.getByRole('button', { name: 'Uitleg bewaren' }).click();
  await expect(page.getByTestId('explanation')).toContainText('Beginbalans volgt nog', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Uitleg intrekken' }).click();
  await expect(page.getByTestId('explanation')).toHaveCount(0, { timeout: 20_000 });

  // The director owes the company from 1 July: 184 days, first with the official rate and then with one of 3%.
  await page.goto('/memoriaal/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-07-01`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Voorschot aan de bestuurder');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '489100 - Rekening-courant bestuurder' });
  await page.getByLabel('Debet regel 1').fill('3.650,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '570000 - Kas' });
  await page.getByLabel('Credit regel 2').fill('3.650,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.goto(`/rapporten/jaareinde/rekening-courant?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('interest-debit')).toContainText('184 dagen');
  await page.getByLabel('Rentevoet debetstand (%)').fill('3');
  await page.getByRole('button', { name: 'Berekenen' }).click();
  await expect(page.getByTestId('interest-debit')).toContainText(/55,(20|05)/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Boeking klaarzetten' }).click();
  await expect(page.getByTestId('interest-entry')).toContainText('als concept', { timeout: 20_000 });

  // The profit of the year over a dividend: the test first, then the draft with its documents.
  await page.goto('/memoriaal/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-07-02`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Omzet van het jaar');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '570000 - Kas' });
  await page.getByLabel('Debet regel 1').fill('50.000,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '700000 - Omzet' });
  await page.getByLabel('Credit regel 2').fill('50.000,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.goto(`/rapporten/jaareinde/dividend?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Dividend, bruto').fill('900.000,00');
  await page.getByRole('button', { name: 'Boeking klaarzetten' }).click();
  await expect(page.getByTestId('dividend-form')).toContainText('overgedragen winst', { timeout: 20_000 });
  await page.getByLabel('Dividend, bruto').fill('10.000,00');
  await page.getByRole('button', { name: 'Boeking klaarzetten' }).click();
  await expect(page.getByTestId('dividend-item')).toContainText('als concept klaar', { timeout: 20_000 });
  await page.getByTestId('dividend-item').getByRole('link', { name: 'als concept klaar bij Memoriaal' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByRole('button', { name: 'Definitief maken' })).toHaveCount(0, { timeout: 20_000 });
  await page.goto(`/rapporten/jaareinde/dividend?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('dividend-item')).toContainText('definitief in de boeken');
  await page.getByText('Dividend toekennen en roerende voorheffing berekenen').click();
  await page.getByLabel('Toegekend of betaalbaar gesteld op').fill(`${YEAR + 1}-01-01`);
  await page.getByLabel('Gewoon dividend').fill('10.000,00');
  await page.getByLabel('Vaststelling van het bestuursorgaan').fill('Genoeg geld voor de volgende twaalf maanden.');
  await page.getByLabel('Vastgesteld door').fill('Voorbeeld Bestuurder');
  await page.getByLabel('Vastgesteld op').fill(`${YEAR + 1}-01-01`);
  await page.getByTestId('grant-form').getByRole('button', { name: 'Boeking klaarzetten' }).click();
  await expect(page.getByTestId('dividend-273a')).toContainText('3.000,00', { timeout: 20_000 });
  await expect(page.getByTestId('dividend-273a')).toContainText(`16-01-${YEAR + 1}`);
  await page.getByText('Verslag en notulen (ontwerp)').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Verslag downloaden' }).click()]);
  expect(download.suggestedFilename()).toBe(`verslag-${YEAR}-12-31.txt`);

  // A loan with the schedule of the bank, one repayment from the bank and the drafts at the end of the year.
  await page.goto('/rapporten/jaareinde/leningen/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Naam', { exact: true }).fill('Bestelwagen');
  await page.getByLabel('Geleend van').fill('Voorbeeldbank');
  await page.getByLabel('Vanaf', { exact: true }).fill(`${YEAR}-01-01`);
  await page.getByLabel('Bedrag', { exact: true }).fill('3.000,00');
  await page.getByLabel('Aflossing', { exact: true }).selectOption('own');
  await page.getByLabel('Aflossingsplan van de bank', { exact: true }).fill(`30/06/${YEAR};1.000,00;45,50\n30/06/${YEAR + 1};1.000,00;30,00\n30/06/${YEAR + 2};1.000,00;15,00`);
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  await expect(page).toHaveURL(/jaareinde\/leningen$/, { timeout: 20_000 });
  await expect(page.getByTestId('loan')).toContainText('Bestelwagen');
  await page.goto('/bank');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(ingCsv('NL61TEST0001234567', [{ date: `${YEAR}-06-30`, amountCents: -104_550, name: 'Voorbeeldbank' }])) });
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
  await page.goto('/bank/verwerken');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('loan-option')).toContainText('45,50', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Boek als aflossing' }).click();
  await expect(page.getByTestId('loan-option')).toHaveCount(0, { timeout: 20_000 });
  await page.goto(`/rapporten/jaareinde/leningen?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('loan')).toContainText('2.000,00');
  await page.getByRole('button', { name: `Concepten voor ${YEAR} maken` }).click();
  await expect(page.getByTestId('loan-year-end')).toContainText('concepten klaar', { timeout: 20_000 });
});

test('the full model of the annual accounts', async ({ page }) => {
  test.slow();
  await belgianAdministration(page);
  await page.goto('/memoriaal/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-02-10`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Verkoop');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '570000 - Kas' });
  await page.getByLabel('Debet regel 1').fill('250,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '700000 - Omzet' });
  await page.getByLabel('Credit regel 2').fill('250,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });

  await page.goto(`/rapporten/jaareinde/jaarrekening?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('full-notes')).toHaveCount(0);
  await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Volledig model' });
  await page.getByRole('button', { name: 'Bewaren' }).click();
  await expect(page.getByTestId('full-notes')).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');

  // A number with a decimal, a line of a table, a text and a participation stay after saving; a wrong number is refused.
  const section = (id: string) => page.getByTestId(`note-section-${id}`);
  await section('6.10').locator('summary').click();
  await expect(section('6.10')).toContainText('9087');
  const employees = page.locator('[name="v.9087"]');
  await employees.fill('2,55');
  await page.getByRole('button', { name: 'Bewaren' }).click();
  await expect(page.getByTestId('annual-accounts-form').getByRole('alert')).toContainText('9087', { timeout: 20_000 });
  await employees.fill('2,5');
  await section('6.14').locator('summary').click();
  await page.locator('[name="l.6.14-9.0.title"]').fill('Borg voor de huur');
  await page.locator('[name="l.6.14-9.0.amount"]').fill('1.250,00');
  await section('6.5.1').locator('summary').click();
  await page.locator('[name="part0.name"]').fill('Voorbeeld Dochter');
  await page.locator('[name="part0.direct"]').fill('60');
  await page.getByRole('button', { name: 'Bewaren' }).click();
  await expect(page.locator('[name="part1.name"]')).toHaveCount(1, { timeout: 20_000 });
  await page.reload();
  await expect(employees).toHaveValue('2,5');
  await expect(page.locator('[name="l.6.14-9.0.amount"]')).toHaveValue('1.250,00');
  await expect(page.locator('[name="part0.direct"]')).toHaveValue('60,00');
  await expect(page.getByTestId('annual-accounts-missing')).toContainText('Deelneming Voorbeeld Dochter');
});

test('the contact person for filings is saved, offered with the accounts and taken away', async ({ page }) => {
  await belgianAdministration(page, YEAR);
  await page.goto('/instellingen');
  await page.getByRole('button', { name: 'Contactpersoon voor aangiften' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Contactpersoon voor aangiften');
  await page.waitForLoadState('networkidle');
  const fields = { 'Kantoor of onderneming': 'Voorbeeld Accountants', Voornaam: 'An', Naam: 'Voorbeeld', Functie: 'Accountant', Straat: 'Dorp', Huisnummer: '2', Postcode: '9000', Gemeente: 'Gent', 'E-mailadres': 'an@voorbeeld.example', Telefoonnummer: '09 000 00 00' };
  for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel('Dit kantoor dient mijn btw-aangiften').check();
  await page.getByRole('button', { name: 'Bewaren' }).click();
  await expect(page.getByTestId('filing-contact-form').getByRole('alert')).toContainText('ondernemingsnummer', { timeout: 20_000 });
  await page.getByLabel('Ondernemingsnummer', { exact: true }).fill('0123.456.749');
  await page.getByRole('button', { name: 'Bewaren' }).click();
  await expect(page.getByTestId('filing-contact-remove')).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(page.getByLabel('Kantoor of onderneming')).toHaveValue('Voorbeeld Accountants');
  await expect(page.getByLabel('Dit kantoor dient mijn btw-aangiften')).toBeChecked();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/contactpersoon.png`, fullPage: true });
  await page.goto(`/rapporten/jaareinde/jaarrekening?jaar=${YEAR}`);
  await expect(page.getByRole('button', { name: 'Pakket voor de Nationale Bank (zip)' })).toBeDisabled();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/jaarrekening.png` });
  await page.goto('/instellingen/aangiften');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Contactpersoon weghalen' }).click();
  await expect(page.getByLabel('Kantoor of onderneming')).toHaveValue('', { timeout: 20_000 });
});

/** The tax rates are known for this year; the mocked reading of a document has a date in it. */
const TAX_YEAR = 2026;

test('the tax of a company, the pages around it, a second reading and an advice', async ({ page }) => {
  test.slow();
  await belgianAdministration(page, TAX_YEAR);
  const open = async (path: string, heading: string) => {
    await page.goto(`${path}?jaar=${TAX_YEAR}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(heading, { timeout: 20_000 });
    await page.waitForLoadState('networkidle');
  };

  // Every page of the year works in an administration without any booking.
  for (const [path, heading] of [
    ['wagens', 'Wagenregister'],
    ['fiches', 'Fiches 281.50'],
    ['lonen', 'Lonen'],
    ['eigen-ondernemingen', 'Tussen eigen ondernemingen'],
    ['jaarrekening', 'Jaarrekening'],
    ['omzet-btw', 'Omzet en btw-aangiften'],
    ['dividend', 'Dividend'],
    ['leningen', 'Leningen'],
    ['rekening-courant', 'Rente op de rekening-courant'],
    ['vorige-jaarrekening', 'Vorige jaarrekening'],
  ] as const) await open(`/rapporten/jaareinde/${path}`, heading);
  await open('/bank/betaaldiensten', 'Stripe');

  // Turnover without a VAT code is in the books and in no return: named, then explained in the yearly check.
  await page.goto('/memoriaal/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Datum', { exact: true }).fill(`${TAX_YEAR}-02-10`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Kasverkoop zonder code');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '570000 - Kas' });
  await page.getByLabel('Debet regel 1').fill('250,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '700000 - Omzet' });
  await page.getByLabel('Credit regel 2').fill('250,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await open('/rapporten/jaareinde/omzet-btw', 'Omzet en btw-aangiften');
  await expect(page.getByTestId('turnover-total')).toContainText('250,00');
  await expect(page.getByTestId('turnover-group')).toHaveAttribute('data-reason', 'no_vat_code');
  await expect(page.getByTestId('turnover-group')).toContainText('Kasverkoop zonder code');
  await page.getByRole('main').getByRole('link', { name: 'Jaarcontrole', exact: true }).click();
  await expect(page.getByTestId('step-vat')).toContainText('omzet', { timeout: 20_000 });

  // An account in dollars.
  await open('/rapporten/jaareinde/valuta', 'Vreemde valuta');
  await page.getByLabel('Naam', { exact: true }).fill('Dollarrekening');
  await page.getByLabel('Munt', { exact: true }).fill('USD');
  await page.getByLabel('Grootboekrekening').selectOption({ label: '570000 Kas' });
  await page.getByLabel('Datum', { exact: true }).fill(`${TAX_YEAR}-01-01`);
  await page.getByLabel('Beginsaldo in de munt').fill('108,50');
  await page.getByLabel('Waarde in euro in de boeken').fill('100,00');
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  await expect(page.getByTestId('currency-balance')).toContainText('108,50 USD, in de boeken voor EUR 100,00', { timeout: 20_000 });

  // A country that is on no list in the app, for form 275F.
  await open('/rapporten/jaareinde/belastingparadijzen', 'Betalingen naar belastingparadijzen');
  await expect(page.getByTestId('form-state')).toContainText('Onder de grens');
  await page.getByText('Land toevoegen').click();
  await page.getByLabel('Land (twee letters)').fill('mt');
  await page.getByLabel('Bron').fill('Lijst van Staten, voorbeeld');
  await page.getByRole('button', { name: 'Toevoegen', exact: true }).click();
  await expect(page.getByText('Zelf toegevoegd: Malta (MT)')).toBeVisible({ timeout: 20_000 });

  // A receipt, read by the mocked extraction, booked and then read again.
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('upload-input').setInputFiles({ name: 'hosting.pdf', mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`) });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '612400 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  await open('/rapporten/jaareinde/steekproef', 'Steekproef inkoop');
  await page.getByRole('button', { name: 'Steekproef starten' }).click();
  await expect(page.getByTestId('review')).toContainText('1 van 1 stukken, 1 in orde', { timeout: 20_000 });

  // The calculation says what is still provisional; the advice stands next to its figures.
  await open('/rapporten/jaareinde/vennootschapsbelasting', 'Vennootschapsbelasting');
  await expect(page.getByTestId('tax-provisional')).toContainText('nog niet afgesloten');
  await open('/rapporten/jaareinde/advies', 'Fiscaal advies');
  await expect(page.getByTestId('advice-confirm')).toContainText('boekhouder');
  await page.getByText('Zelf een advies schrijven').click();
  await page.getByLabel('Samenvatting').fill('Betaal vooraf.');
  await page.getByLabel('Aanbeveling 1').fill('Voorafbetaling');
  await page.getByLabel('Uitleg').first().fill('<b>Vet</b> blijft gewone tekst.');
  await page.getByLabel('Bedrag', { exact: true }).first().fill('1.000,00');
  await page.getByLabel('Uiterste datum').first().fill(`${TAX_YEAR}-12-20`);
  await page.getByRole('button', { name: 'Nieuwe versie bewaren' }).click();
  // Without a legal basis it is refused, and what was typed stays.
  await expect(page.getByTestId('advice-form').getByRole('alert')).toContainText('wettelijke basis', { timeout: 20_000 });
  await expect(page.getByLabel('Aanbeveling 1')).toHaveValue('Voorafbetaling');
  await page.getByLabel('Wettelijke basis').first().fill('Art. 218 WIB 92');
  await page.getByRole('button', { name: 'Nieuwe versie bewaren' }).click();
  await expect(page.getByTestId('advice')).toContainText('<b>Vet</b> blijft gewone tekst.', { timeout: 20_000 });
  await expect(page.getByTestId('advice')).toContainText('EUR 1.000,00');
});
