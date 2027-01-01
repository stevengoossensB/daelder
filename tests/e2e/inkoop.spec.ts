import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from './test';
import { invoiceText, textPdf, ublInvoice } from '../helpers/purchases';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// Purchase flow through the UI with the mocked extraction (EXTRACTION_MOCK=1 in playwright.config.ts): upload a
// generated pdf, review the proposal, create the supplier, pick the account, book, and check the journal entry in
// the UI and the database. A second upload gets the remembered supplier and account; the same bytes give the same document.

const ID_URL = /\/inkoop\/[0-9a-f-]{36}$/;

/** A minimal valid pdf with a random comment, so every call has different bytes (and a different sha256). */
function generatedPdf(): Buffer {
  const body = [
    '%PDF-1.4',
    `% e2e ${randomUUID()}`,
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
    'trailer << /Root 1 0 R /Size 4 >>',
    '%%EOF',
    '',
  ].join('\n');
  return Buffer.from(body, 'latin1');
}

async function upload(page: Page, file: Buffer, name: string): Promise<string> {
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name, mimeType: 'application/pdf', buffer: file });
  await expect(page).toHaveURL(ID_URL, { timeout: 30_000 });
  return page.url().split('/').pop()!;
}

/** Debit and credit cell texts of the journal line whose account name contains `account`. */
async function journalLine(page: Page, account: string): Promise<{ debit: string; credit: string }> {
  const row = page.getByTestId('journal-entry').getByTestId('journal-line').filter({ hasText: account });
  await expect(row).toHaveCount(1);
  const cells = row.getByRole('cell');
  return { debit: ((await cells.nth(1).textContent()) ?? '').trim(), credit: ((await cells.nth(2).textContent()) ?? '').trim() };
}

test('purchase invoice from upload to booked journal entry, with a remembered supplier and deduplication', async ({ page }) => {
  // Many screens, and the development server builds each of them on the first visit.
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  // Upload: the mocked extraction fills the proposal
  const file1 = generatedPdf();
  const id1 = await upload(page, file1, 'hosting-maart.pdf');
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible();
  await expect(page.getByLabel('Naam leverancier')).toHaveValue('Voorbeeld Hosting B.V.');
  await expect(page.getByLabel('Btw-id leverancier')).toHaveValue('NL000099998B57');
  await expect(page.getByLabel('Factuurnummer')).toHaveValue('VH-2026-0042');
  await expect(page.getByLabel('Factuurdatum')).toHaveValue('2026-03-02');
  await expect(page.getByLabel('Omschrijving', { exact: true })).toHaveValue('Hosting maart 2026');
  await expect(page.getByLabel('Bedrag excl. btw regel 1')).toHaveValue('100,00');
  await expect(page.getByTestId('total-vat')).toHaveText('EUR 21,00');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 121,00');
  await expect(page.getByTestId('document-preview').locator('iframe')).toBeVisible();

  // Nothing is booked without confirmation
  const before = await ownerQuery<{ n: string }>('select count(*)::text as n from journal_entries where purchase_document_id = $1', [id1]);
  expect(Number(before[0]!.n)).toBe(0);

  // Create the supplier from the extraction, choose the account, book
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });

  // Journal entry in the UI
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line')).toHaveCount(3);
  expect(await journalLine(page, 'Hosting en domeinen')).toEqual({ debit: 'EUR 100,00', credit: '' });
  expect(await journalLine(page, 'Te vorderen btw')).toEqual({ debit: 'EUR 21,00', credit: '' });
  expect(await journalLine(page, 'Crediteuren')).toEqual({ debit: '', credit: 'EUR 121,00' });
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 121,00');

  // Journal entry in the database: balanced, exactly these amounts
  const rows = await ownerQuery<{ amount_cents: string }>(
    'select l.amount_cents::text as amount_cents from journal_lines l join journal_entries e on e.id = l.entry_id where e.purchase_document_id = $1 order by l.amount_cents',
    [id1],
  );
  const amounts = rows.map((r) => Number(r.amount_cents));
  expect(amounts.reduce((a, b) => a + b, 0)).toBe(0);
  expect(amounts).toEqual([-12100, 2100, 10000]);

  // Second document: supplier matched, account remembered
  const id2 = await upload(page, generatedPdf(), 'hosting-april.pdf');
  expect(id2).not.toBe(id1);
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible();
  await expect(page.getByLabel('Leverancier', { exact: true }).locator('option:checked')).toHaveText('Voorbeeld Hosting B.V.');
  await expect(page.getByLabel('Kostenrekening regel 1').locator('option:checked')).toHaveText('4220 Hosting en domeinen');
  const second = await ownerQuery<{ n: string }>('select count(*)::text as n from journal_entries where purchase_document_id = $1', [id2]);
  expect(Number(second[0]!.n)).toBe(0);

  // The same bytes again land on the same document
  const again = await upload(page, file1, 'hosting-maart-nog-eens.pdf');
  expect(again).toBe(id1);

  // The list shows both documents
  await page.goto('/inkoop');
  const list = page.getByTestId('purchase-list');
  await expect(list.getByRole('row').filter({ hasText: 'Geboekt' })).toHaveCount(1);
  await expect(list.getByRole('row').filter({ hasText: 'Concept' })).toHaveCount(1);
  await expect(list).toContainText('EUR 121,00');

  // The second document has the same invoice number (B71): a warning with a link, and booking asks first
  await page.goto(`/inkoop/${id2}`);
  await expect(page.getByTestId('warnings')).toContainText('Factuurnummer VH-2026-0042 van deze leverancier staat ook op een ander geboekt stuk');
  await expect(page.getByTestId('warnings').getByRole('link', { name: 'Bekijk het andere stuk' })).toHaveAttribute('href', `/inkoop/${id1}`);
  const confirm = page.getByTestId('confirm-duplicate');
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(confirm).toContainText('Er is nu niets geboekt');
  await confirm.getByRole('button', { name: 'Annuleren' }).click();
  await expect(confirm).toBeHidden();
  const refused = await ownerQuery<{ n: string }>('select count(*)::text as n from journal_entries where purchase_document_id = $1', [id2]);
  expect(Number(refused[0]!.n)).toBe(0);
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Toch boeken' }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('warnings').getByRole('link', { name: 'Bekijk het andere stuk' })).toHaveAttribute('href', `/inkoop/${id1}`);
});

test('choosing a supplier keeps amounts that were corrected on the screen', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await upload(page, generatedPdf(), 'eerste.pdf');
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  // Under another name the supplier is not recognised on the next document, so it has to be chosen
  await ownerQuery("update contacts set company_name = 'Hosting onder andere naam', vat_id = null, kvk_number = null where administration_id = (select id from administrations where name = $1)", [administration]);

  await upload(page, generatedPdf(), 'tweede.pdf');
  await page.getByRole('button', { name: 'Bestaande leverancier kiezen' }).click();
  await page.getByLabel('Bedrag excl. btw regel 1').fill('90,00');
  await page.getByLabel('Btw-bedrag regel 1').fill('18,90');
  await page.getByLabel('Leverancier', { exact: true }).selectOption({ label: 'Hosting onder andere naam' });
  await expect(page.getByTestId('form-success')).toContainText('Je eigen regels zijn behouden');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 108,90');
});

// Read by the app itself, also when an AI is set up: a real xml file through the browser and the bundled server.
test('an e-invoice fills the form without AI, with the pdf inside it or a link to the file', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const uploadXml = async (number: string, pdf?: Uint8Array) => {
    await page.goto('/inkoop');
    await page.getByTestId('upload-input').setInputFiles({ name: `${number}.xml`, mimeType: 'text/xml', buffer: Buffer.from(ublInvoice(number, { pdf })) });
    await expect(page).toHaveURL(ID_URL, { timeout: 30_000 });
  };

  await uploadXml('UBL-1', textPdf(invoiceText('UBL-1')));
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible();
  await expect(page.getByLabel('Naam leverancier')).toHaveValue('Voorbeeld Hosting B.V.');
  await expect(page.getByLabel('Factuurnummer')).toHaveValue('UBL-1');
  await expect(page.getByLabel('Vervaldatum')).toHaveValue('2026-03-16');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 121,00');
  await expect(page.getByTestId('document-preview').locator('iframe')).toBeVisible();

  await uploadXml('UBL-2');
  await expect(page.getByTestId('document-preview')).toContainText('E-factuur zonder pdf');
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'UBL-2.xml downloaden' }).click();
  expect((await download).suggestedFilename()).toBe('UBL-2.xml');

  // Another xml file is refused with a reason.
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name: 'iets.xml', mimeType: 'text/xml', buffer: Buffer.from('<?xml version="1.0"?><iets/>') });
  await expect(page.getByText('Het xml-bestand is geen e-factuur (UBL)')).toBeVisible();
});

test('several files at once: every file has a result, and a refused one does not stop the others', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const known = generatedPdf();
  const knownId = await upload(page, known, 'bekend.pdf');

  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('upload-input').setInputFiles([
    { name: 'iets.xml', mimeType: 'text/xml', buffer: Buffer.from('<?xml version="1.0"?><iets/>') },
    { name: 'te-groot.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([generatedPdf(), Buffer.alloc(20 * 1024 * 1024)]) },
    { name: 'kopie.pdf', mimeType: 'application/pdf', buffer: known },
    { name: 'nieuw-1.pdf', mimeType: 'application/pdf', buffer: generatedPdf() },
    { name: 'nieuw-2.pdf', mimeType: 'application/pdf', buffer: generatedPdf() },
  ]);
  const results = page.getByTestId('upload-result');
  await expect(results).toHaveCount(5);
  await expect(results.nth(4)).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  await expect(results.nth(0)).toHaveAttribute('data-state', 'refused');
  await expect(results.nth(1)).toContainText('groter dan 20 MB');
  await expect(results.nth(2)).toHaveAttribute('data-state', 'duplicate');
  await expect(results.nth(2).getByRole('link')).toHaveAttribute('href', `/inkoop/${knownId}`);
  await expect(results.nth(3)).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('upload-summary')).toHaveText('Klaar: 2 concepten gemaakt, 1 al eerder geüpload, 2 niet geüpload.');

  // The user stays on the list, which shows the new drafts.
  await expect(page).toHaveURL(/\/inkoop$/);
  await expect(page.getByTestId('purchase-list').getByRole('row')).toHaveCount(4);
  await results.nth(3).getByRole('link').click();
  await expect(page).toHaveURL(ID_URL);
});

test('several files dropped at once are all uploaded', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  const transfer = await page.evaluateHandle((contents) => {
    const t = new DataTransfer();
    contents.forEach((c, i) => t.items.add(new File([c], `bon-${i}.pdf`, { type: 'application/pdf' })));
    return t;
  }, [generatedPdf().toString('latin1'), generatedPdf().toString('latin1')]);
  await page.getByTestId('upload-area').dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.locator('[data-testid="upload-result"][data-state="done"]')).toHaveCount(2, { timeout: 60_000 });
});

test('leaving the app while files still wait asks first, and another page of the app does not stop them', async ({ page }) => {
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/inkoop');
  await page.waitForLoadState('networkidle');
  // Every file after the first waits until the test lets it go.
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  let posts = 0;
  await page.route('**/inkoop', async (route) => {
    if (route.request().method() === 'POST' && ++posts > 1) await released;
    await route.continue();
  });
  await page.getByTestId('upload-input').setInputFiles([1, 2, 3].map((n) => ({ name: `bon-${n}.pdf`, mimeType: 'application/pdf', buffer: generatedPdf() })));
  const results = page.getByTestId('upload-result');
  await expect(results.nth(1)).toHaveAttribute('data-state', 'busy', { timeout: 60_000 });
  await expect(results.nth(0)).toHaveAttribute('data-state', 'done');
  await expect(results.nth(0).getByRole('link')).toHaveCount(0);

  const asked = page.waitForEvent('dialog');
  // Not page.reload(): that keeps waiting for a page that never comes.
  await page.evaluate(() => void setTimeout(() => location.reload()));
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await expect(results).toHaveCount(3);

  await page.getByRole('link', { name: 'Contacten' }).first().click();
  release();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 30_000 });
  await expect(async () => {
    const [row] = await ownerQuery<{ n: string }>('select count(*)::text as n from purchase_documents d join administrations a on a.id = d.administration_id where a.name = $1', [administration]);
    expect(row!.n).toBe('3');
  }).toPass({ timeout: 30_000 });
});

test('reversing proposes the date of the booking, and today with an explanation once its quarter is closed (B242)', async ({ page }) => {
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const booking = page.getByTestId('journal-entry');
  const dates = (id: string) => ownerQuery<{ date: string; vat_date: string }>('select date::text, vat_date::text from journal_entries where purchase_document_id = $1 and reverses_entry_id is not null', [id]);

  const first = await upload(page, generatedPdf(), 'open.pdf');
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(booking).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  const form = page.getByTestId('reverse-form');
  await expect(form.getByLabel('Datum tegenboeking')).toHaveValue('2026-03-02');
  await expect(page.getByTestId('reverse-notice')).toHaveCount(0);
  // A later date moves the entry, not the VAT.
  await form.getByLabel('Datum tegenboeking').fill('2026-04-05');
  await form.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(page).not.toHaveURL(new RegExp(first), { timeout: 20_000 });
  expect(await dates(first)).toEqual([{ date: '2026-04-05', vat_date: '2026-03-02' }]);

  // Booked again, and the quarter closed.
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(booking).toBeVisible({ timeout: 20_000 });
  const second = page.url().split('/').pop()!;
  await page.goto('/rapporten/periodes?jaar=2026');
  await page.getByTestId('close-quarter-1').click();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await page.goto(`/inkoop/${second}`);
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
  await expect(form.getByLabel('Datum tegenboeking')).toHaveValue(today);
  await expect(page.getByTestId('reverse-notice')).toContainText('De tegenboeking wordt een correctie op die aangifte.');
  await page.screenshot({ path: test.info().outputPath('reverse-notice.png'), fullPage: true });
  await form.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(page.getByTestId('warnings')).toContainText('Dit concept vervangt een stuk waarvan de tegenboeking een correctie is op de aangifte over het eerste kwartaal van 2026.', { timeout: 20_000 });
  // The VAT of a correction counts in the first quarter without a return (B250).
  expect(await dates(second)).toEqual([{ date: today, vat_date: '2026-06-30' }]);
});

test('VAT rounded per line asks for the number of lines on the document, an ordinary line does not (B243)', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const id = await upload(page, generatedPdf(), 'per-regel.pdf');
  const count = page.getByLabel('Aantal regels op het stuk bij regel 1');
  await expect(page.getByTestId('total-vat')).toHaveText('EUR 21,00');
  await expect(count).toHaveCount(0);

  // 4 x EUR 12,50 at 21%, rounded per line.
  await page.getByLabel('Bedrag excl. btw regel 1').fill('50,00');
  await page.getByLabel('Btw-bedrag regel 1').fill('10,52');
  await expect(page.getByTestId('document-line-counts')).toContainText('een verschil van EUR 0,02');
  await page.screenshot({ path: test.info().outputPath('line-count.png'), fullPage: true });
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(page.getByTestId('form-error')).toContainText('Rondt de leverancier de btw per regel af', { timeout: 20_000 });
  await count.fill('4');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 60,52');
  await expect(count).toBeVisible();
  await page.getByRole('button', { name: 'Boeken', exact: true }).click();
  await expect(page.getByTestId('journal-entry')).toBeVisible({ timeout: 20_000 });
  expect(await journalLine(page, 'Te vorderen btw')).toEqual({ debit: 'EUR 10,52', credit: '' });
  await expect(page.getByTestId('purchase-line')).toContainText('Staat voor 4 regels van het stuk.');
  expect(await ownerQuery('select document_line_count from purchase_document_lines where purchase_document_id = $1', [id])).toEqual([{ document_line_count: 4 }]);
});

test('VAT that is far off is no rounding: the message stays, without the question about lines (B243)', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await upload(page, generatedPdf(), 'verkeerd.pdf');
  await page.getByLabel('Btw-bedrag regel 1').fill('90,00');
  await expect(page.getByTestId('document-line-counts')).toContainText('een verschil van EUR 69,00. Controleer de btw.');
  await expect(page.getByLabel('Aantal regels op het stuk bij regel 1')).toHaveCount(0);
});
