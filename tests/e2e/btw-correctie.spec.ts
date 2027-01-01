import { randomUUID } from 'node:crypto';
import { ingCsv } from '../helpers/bank';
import { draftInvoice, prepareInvoicing } from './bookkeeping';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';
import { shot } from './mail/helpers';
import { type Page, expect, test } from './test';

// Booking VAT that belongs in a quarter whose return is closed (B250, B254): every screen says so before the click,
// or asks when it did not know yet and books nothing when that is cancelled, and says afterwards that it is a correction. The mocked extraction gives an invoice of
// 2 March 2026, EUR 100,00 + EUR 21,00, so the first quarter of 2026 is the closed one. Only invented data.

const YEAR = 2026;
const NOTE = `Correctie op de btw-aangifte over Q1 ${YEAR}`;

async function signUp(page: Page): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  return administration;
}

async function closeFirstQuarter(page: Page) {
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await page.getByTestId('close-quarter-1').click();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
}

async function uploadReceipt(page: Page): Promise<string> {
  const pdf = Buffer.from(`%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByLabel('Factuurdatum')).toHaveValue(`${YEAR}-03-02`);
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  return page.url().split('/').pop()!;
}

const bookButton = (page: Page) => page.getByRole('button', { name: 'Boeken', exact: true });
const question = (page: Page) => page.getByTestId('confirm-vat-correction');
const notice = (page: Page) => page.getByTestId('vat-correction-notice');
const reversedAs = (page: Page) => page.getByTestId('reversed-as-correction');
const REVERSED = `Tegengeboekt als correctie op de btw-aangifte over Q1 ${YEAR}.`;
const note = (page: Page) => page.getByTestId('vat-correction-note');

/** The entries of the administration, oldest first, each with the first day of the quarter it corrects. */
const entries = (administration: string) =>
  ownerQuery<{ date: string; vat_date: string; corrects: string | null; reversal: boolean }>(
    `select e.date::text, e.vat_date::text, c.period_start::text as corrects, e.reverses_entry_id is not null as reversal
     from journal_entries e join administrations a on a.id = e.administration_id
     left join vat_corrections c on c.administration_id = e.administration_id and c.entry_id = e.id
     where a.name = $1 and e.source_type in ('purchase_document', 'sales_invoice', 'manual', 'bank_transaction') order by e.entry_no`,
    [administration],
  );

/** An entry on `date` that corrects the first quarter: its VAT counts from the first day of the second (B250). */
const correction = (date: string, vatDate: string, reversal = false) => ({ date, vat_date: vatDate, corrects: `${YEAR}-01-01`, reversal });

/** Saves the draft with a date in an open quarter and types the old one again, so the screen cannot know the correction. */
async function retypeDate(page: Page) {
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-04-02`);
  await expect(notice(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Opslaan' }).click();
  await expect(page.getByText('Concept opgeslagen.')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-03-02`);
  await expect(notice(page)).toHaveCount(0);
}

test('a forgotten receipt of a closed quarter says beforehand that it is a correction, and its button confirms that', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  await closeFirstQuarter(page);

  await uploadReceipt(page);
  await expect(notice(page)).toContainText(`De btw-aangifte over Q1 ${YEAR} is al afgesloten. Als je dit boekt, wordt het een correctie op die aangifte.`);
  await expect(notice(page)).toContainText('Tot en met EUR 1.000 btw in totaal');
  await expect(question(page)).toHaveCount(0);
  await shot(page, 'correctie-inkoop-vooraf');
  await bookButton(page).click();
  await expect(note(page)).toHaveText(NOTE, { timeout: 20_000 });
  await expect(page.getByTestId('journal-entry')).toBeVisible();
  await shot(page, 'correctie-inkoop-na');
  expect(await entries(administration)).toEqual([correction(`${YEAR}-03-02`, `${YEAR}-04-01`)]);

  // The same number again: only the question about the duplicate is left.
  await uploadReceipt(page);
  await expect(notice(page)).toBeVisible();
  await bookButton(page).click();
  const duplicate = page.getByTestId('confirm-duplicate');
  await expect(duplicate).toContainText('Er is nu niets geboekt', { timeout: 20_000 });
  await expect(question(page)).toHaveCount(0);
  expect(await entries(administration)).toHaveLength(1);
  await duplicate.getByRole('button', { name: 'Toch boeken' }).click();
  await expect(note(page)).toHaveText(NOTE, { timeout: 20_000 });
  expect(await entries(administration)).toHaveLength(2);
});

test('a receipt whose date was changed on the screen is a correction after a question, also when it may be a duplicate too', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  await closeFirstQuarter(page);

  await uploadReceipt(page);
  await retypeDate(page);
  await bookButton(page).click();
  await expect(question(page)).toContainText(`De btw-aangifte over Q1 ${YEAR} is al afgesloten. Er is nu niets geboekt.`, { timeout: 20_000 });
  await expect(question(page)).toContainText('tot en met EUR 1.000 btw in totaal mag ze mee');
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId('form-error')).toHaveCount(0);
  await shot(page, 'correctie-inkoop');

  // Another date makes the question void.
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-04-02`);
  await expect(question(page)).toHaveCount(0);
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-03-02`);

  // Cancelling books nothing. The draft was saved with this date, so now the screen does know.
  await question(page).getByRole('button', { name: 'Annuleren' }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(notice(page)).toBeVisible({ timeout: 20_000 });
  expect(await entries(administration)).toEqual([]);
  await bookButton(page).click();
  await expect(note(page)).toHaveText(NOTE, { timeout: 20_000 });
  expect(await entries(administration)).toEqual([correction(`${YEAR}-03-02`, `${YEAR}-04-01`)]);

  // The same number again: both questions, one after the other.
  await uploadReceipt(page);
  await retypeDate(page);
  await bookButton(page).click();
  await question(page).getByRole('button', { name: 'Boeken als correctie' }).click();
  const duplicate = page.getByTestId('confirm-duplicate');
  await expect(duplicate).toContainText('Er is nu niets geboekt', { timeout: 20_000 });
  await expect(question(page)).toHaveCount(0);
  expect(await entries(administration)).toHaveLength(1);
  await duplicate.getByRole('button', { name: 'Toch boeken' }).click();
  await expect(note(page)).toHaveText(NOTE, { timeout: 20_000 });
  expect(await entries(administration)).toHaveLength(2);
});

test('reversing a purchase document of a closed quarter says that it is a correction, and its button confirms that', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  const id = await uploadReceipt(page);
  await bookButton(page).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  await expect(note(page)).toHaveCount(0);

  // The page is still open while the quarter is closed in another tab: it did not say so, so it asks.
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await expect(page.getByTestId('reverse-notice')).toHaveCount(0);
  const other = await page.context().newPage();
  await closeFirstQuarter(other);
  await other.close();
  const form = page.getByTestId('reverse-form');
  await form.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(question(page)).toContainText('Er is nu niets tegengeboekt.', { timeout: 20_000 });
  await question(page).getByRole('button', { name: 'Annuleren' }).click();
  expect(await entries(administration)).toHaveLength(1);

  await page.goto(`/inkoop/${id}`);
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await expect(page.getByTestId('reverse-notice')).toContainText('De tegenboeking wordt een correctie op die aangifte.');
  await expect(page.getByTestId('reverse-notice')).toContainText('Tot en met EUR 1.000 btw in totaal');
  await shot(page, 'correctie-inkoop-tegenboeken');
  await form.getByLabel('Datum tegenboeking').fill(`${YEAR}-05-05`);
  await form.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(page).not.toHaveURL(new RegExp(id), { timeout: 20_000 });
  expect(await entries(administration)).toEqual([
    { date: `${YEAR}-03-02`, vat_date: `${YEAR}-03-02`, corrects: null, reversal: false },
    correction(`${YEAR}-05-05`, `${YEAR}-05-05`, true),
  ]);
  // The new draft has the old date, so it is a correction as well.
  await expect(notice(page)).toBeVisible();
  await page.goto(`/inkoop/${id}`);
  await expect(page.getByTestId('reversed-notice')).toContainText('Dit stuk is tegengeboekt.');
  await expect(reversedAs(page)).toHaveText(REVERSED);
  await shot(page, 'correctie-inkoop-tegengeboekt');
});

test('a memoriaal names the closed quarter it corrects, and its reversal is a correction too', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  const field = page.getByLabel('Verbetert de btw-aangifte over');
  const fill = async () => {
    await page.goto('/memoriaal/nieuw');
    await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-03-20`);
    await page.getByLabel('Omschrijving', { exact: true }).fill('Btw vergeten');
    await page.getByLabel('Rekening regel 1').selectOption({ label: '0510 - Privéstortingen' });
    await page.getByLabel('Debet regel 1').fill('21,00');
    await page.getByLabel('Rekening regel 2').selectOption({ label: '1500 - Te betalen btw' });
    await page.getByLabel('Btw-code regel 2').selectOption({ label: 'V21 - Verkoop 21%' });
    await page.getByLabel('Credit regel 2').fill('21,00');
  };

  // No closed quarter, so nothing to choose.
  await fill();
  await expect(field).toHaveCount(0);
  await closeFirstQuarter(page);

  await page.goto('/memoriaal/nieuw');
  await expect(page.getByLabel('Omschrijving', { exact: true })).toBeVisible();
  await expect(field).toHaveCount(0);
  await fill();
  await expect(field.locator('option')).toHaveText(['Geen: de btw telt in het kwartaal van de datum', `Q1 ${YEAR}`]);
  await expect(page.getByTestId('corrects-quarter-closed')).toContainText(`De btw-aangifte over Q1 ${YEAR} is al afgesloten.`);
  await field.selectOption(`Q1 ${YEAR}`);
  await expect(page.getByTestId('corrects-quarter-closed')).toHaveCount(0);
  await expect(page.getByTestId('corrects-quarter-hint')).toContainText('Deze boeking wordt een correctie op die aangifte.');

  // The draft keeps the choice.
  await page.getByRole('button', { name: 'Concept opslaan' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await page.reload();
  await expect(field).toHaveValue(`Q1 ${YEAR}`);
  await shot(page, 'correctie-memoriaal');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  await expect(note(page)).toHaveText(NOTE);
  await expect(field).toHaveCount(0);
  await shot(page, 'correctie-memoriaal-na');

  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  const box = page.getByTestId('reverse-box');
  await box.getByLabel('Datum tegenboeking').fill(`${YEAR}-05-05`);
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('entry-reversed')).toBeVisible({ timeout: 20_000 });
  await expect(reversedAs(page)).toHaveText(REVERSED);
  expect(await entries(administration)).toEqual([correction(`${YEAR}-03-20`, `${YEAR}-04-01`), correction(`${YEAR}-05-05`, `${YEAR}-05-05`, true)]);
});

test('a bank transaction with a VAT code in a closed quarter: left out of all proposals at once, asked with the keyboard, and reversed', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  await closeFirstQuarter(page);
  await page.goto('/bank/regels');
  await page.getByLabel('Naam', { exact: true }).fill('Hosting');
  await page.getByLabel('Waarde', { exact: true }).fill('Cloudhost');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).selectOption({ label: '4220 - Hosting en domeinen' });
  await page.getByRole('combobox', { name: 'Btw-code' }).selectOption({ label: 'I21 - Inkoop 21%' });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByTestId('rule-row').filter({ hasText: 'Hosting' })).toHaveCount(1);
  await page.goto('/bank');
  const csv = ingCsv('NL61TEST0009999994', [{ date: `${YEAR}-02-03`, amountCents: -1210, name: 'Cloudhost Noord B.V.', iban: 'NL02TEST0000000055' }]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });

  await page.goto('/bank');
  await page.getByRole('button', { name: 'Bevestig alle voorstellen' }).click();
  await page.getByRole('button', { name: 'Ja, boek alles' }).click();
  const result = page.getByTestId('confirm-all-result');
  await expect(result).toContainText(`valt in Q1 ${YEAR}, waarvan de btw al is afgesloten`, { timeout: 20_000 });
  expect(await entries(administration)).toEqual([]);
  await shot(page, 'correctie-bank-voorstellen');
  await result.getByRole('link', { name: 'Naar de transactie' }).click();

  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -12,10', { timeout: 20_000 });
  await expect(page.getByTestId('proposal-correction')).toContainText(`De btw van Q1 ${YEAR} is al afgesloten.`);
  await expect(page.getByTestId('rule-proposal')).toContainText('(Enter vraagt eerst om een bevestiging)');
  await expect(page.getByTestId('rule-proposal')).not.toContainText('Enter boekt dit voorstel');
  await page.keyboard.press('Enter');
  await expect(question(page)).toBeFocused({ timeout: 20_000 });
  await expect(question(page)).toContainText('Er is nu niets geboekt.');
  await shot(page, 'correctie-bank');
  // Neither a second Enter nor another key books while it asks; Escape closes it.
  await page.keyboard.press('Enter');
  await page.keyboard.press('t');
  await expect(question(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveCount(0);
  expect(await entries(administration)).toEqual([]);

  await page.keyboard.press('Enter');
  await expect(question(page)).toBeFocused({ timeout: 20_000 });
  await page.keyboard.press('Tab');
  await expect(question(page).getByRole('button', { name: 'Boeken als correctie' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toBeVisible({ timeout: 20_000 });

  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(note(page)).toHaveText(NOTE);
  await page.getByRole('button', { name: 'Tegenboeken', exact: true }).click();
  await expect(page.getByTestId('reverse-notice')).toContainText('De tegenboeking wordt ook een correctie op die aangifte.');
  await expect(page.getByTestId('reverse-notice')).toContainText('Tot en met EUR 1.000 btw in totaal');
  await shot(page, 'correctie-bank-na');
  await page.getByTestId('reverse-form').getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect.poll(() => entries(administration)).toEqual([correction(`${YEAR}-02-03`, `${YEAR}-04-01`), correction(`${YEAR}-02-03`, `${YEAR}-04-01`, true)]);
  await expect(question(page)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Onverwerkt', exact: true }).click();
  await expect(reversedAs(page)).toHaveText(REVERSED, { timeout: 20_000 });
  await shot(page, 'correctie-bank-tegengeboekt');
});

test('reversing a bank booking asks when its quarter was closed after the screen was opened', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  await page.goto('/bank');
  const csv = ingCsv('NL61TEST0009999992', [{ date: `${YEAR}-02-03`, amountCents: -1210, name: 'Cloudhost Noord B.V.', iban: 'NL02TEST0000000055' }]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
  await page.goto('/bank/verwerken');
  await expect(page.getByTestId('no-suggestions')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
  await page.keyboard.type('4220');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
  await page.keyboard.type('I21');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toBeVisible({ timeout: 20_000 });

  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await page.getByRole('button', { name: 'Tegenboeken', exact: true }).click();
  await expect(page.getByTestId('reverse-form')).toBeVisible();
  await expect(page.getByTestId('reverse-notice')).toHaveCount(0);
  const other = await page.context().newPage();
  await closeFirstQuarter(other);
  await other.close();
  await page.getByTestId('reverse-form').getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(question(page)).toContainText('Er is nu niets tegengeboekt.', { timeout: 20_000 });
  expect(await entries(administration)).toHaveLength(1);
  await shot(page, 'correctie-bank-tegenboeken');
  await question(page).getByRole('button', { name: 'Tegenboeken als correctie' }).click();
  await expect(question(page)).toHaveCount(0, { timeout: 20_000 });
  await expect
    .poll(() => entries(administration))
    .toEqual([{ date: `${YEAR}-02-03`, vat_date: `${YEAR}-02-03`, corrects: null, reversal: false }, correction(`${YEAR}-02-03`, `${YEAR}-04-01`, true)]);
});

test('a sales invoice dated in a closed quarter says before it is final that it is a correction, and after', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  await prepareInvoicing(page);
  await closeFirstQuarter(page);
  await draftInvoice(page, `${YEAR}-03-10`);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  const box = page.getByTestId('confirm-finalize');
  await expect(box.getByTestId('confirm-notice')).toHaveText(
    `De btw van deze factuur hoort in het eerste kwartaal van ${YEAR}, en die aangifte is al afgesloten. Definitief maken boekt daarom een correctie op die aangifte. Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.`,
  );
  await expect(box).toContainText('Tot en met EUR 1.000 btw in totaal');
  await shot(page, 'correctie-verkoop');
  await box.getByRole('button', { name: 'Annuleren' }).click();
  expect(await entries(administration)).toEqual([]);

  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
  await expect(question(page)).toHaveCount(0);
  await expect(note(page)).toHaveText(NOTE);
  expect(await entries(administration)).toEqual([correction(`${YEAR}-03-10`, `${YEAR}-04-01`)]);
});

test('a sales invoice that is a correction and may already be booked as a receipt keeps the first confirmation while it asks the second', async ({ page }) => {
  test.slow();
  const administration = await signUp(page);
  await prepareInvoicing(page);
  await page.goto('/bank');
  const csv = ingCsv('NL61TEST0009999993', [{ date: `${YEAR}-03-12`, amountCents: 24200, name: 'Klant BV', iban: 'NL91TEST0000000099', description: 'Betaling advieswerk' }]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
  await page.goto('/bank/verwerken');
  await expect(page.getByTestId('no-suggestions')).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
  await page.keyboard.type('8000');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
  await page.keyboard.type('V21');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toBeVisible({ timeout: 20_000 });
  await closeFirstQuarter(page);

  await draftInvoice(page, `${YEAR}-03-10`);
  const receipt = page.getByTestId('confirm-direct-receipt');
  const finalize = async () => {
    await page.getByRole('button', { name: 'Definitief maken', exact: true }).click();
    await expect(page.getByTestId('confirm-notice')).toContainText('Definitief maken boekt daarom een correctie op die aangifte.');
    await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
    await expect(receipt).toContainText('Er is niets definitief gemaakt', { timeout: 20_000 });
  };
  await finalize();
  await receipt.getByRole('button', { name: 'Annuleren' }).click();
  await expect(receipt).toHaveCount(0);
  expect(await entries(administration)).toHaveLength(1);
  await finalize();
  await receipt.getByRole('button', { name: 'Toch definitief maken' }).click();
  await expect(note(page)).toHaveText(NOTE, { timeout: 20_000 });
  await expect(question(page)).toHaveCount(0);
  await shot(page, 'correctie-verkoop-na');
  expect((await entries(administration))[1]).toEqual(correction(`${YEAR}-03-10`, `${YEAR}-04-01`));
});
