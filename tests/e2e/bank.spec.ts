import { type Page, expect, test } from './test';
import { CAMT_FIXTURE, ingCsv } from '../helpers/bank';
import { camtBytes } from '../helpers/camt';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// Bank: from an imported file to a booked journal entry with only the keyboard, then the other keys
// (private, reversing) and the import of a CAMT.053 file. Only anonymised or invented data.

const YEAR = new Date().getFullYear();

async function signUp(page: Page): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  return administration;
}

async function importFile(page: Page, name: string, mimeType: string, buffer: Buffer | Uint8Array) {
  await page.goto('/bank');
  await page.getByTestId('import-input').setInputFiles({ name, mimeType, buffer: Buffer.from(buffer) });
  await expect(page.getByTestId('import-result').or(page.getByTestId('import-error')).first()).toBeVisible({ timeout: 20_000 });
}

async function journalLine(page: Page, account: string): Promise<{ debit: string; credit: string }> {
  const row = page.getByTestId('journal-entry').getByTestId('journal-line').filter({ hasText: account });
  await expect(row).toHaveCount(1);
  const cells = row.getByRole('cell');
  return { debit: ((await cells.nth(1).textContent()) ?? '').trim(), credit: ((await cells.nth(2).textContent()) ?? '').trim() };
}

test('from import to a booked journal entry with only the keyboard', async ({ page }) => {
  const administration = await signUp(page);

  // Company data, contact and a final invoice of EUR 242,00 (as in verkoop.spec.ts)
  await page.goto('/instellingen');
  await page.getByLabel('Adres', { exact: true }).fill('Dorpsstraat 1');
  await page.getByLabel('Postcode', { exact: true }).fill('1234 AB');
  await page.getByLabel('Plaats', { exact: true }).fill('Utrecht');
  await page.getByLabel('KVK-nummer').fill('12345678');
  await page.getByLabel('Btw-id').fill('NL123456789B01');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success').first()).toHaveText('Bedrijfsgegevens opgeslagen.');

  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('5678 CD');
  await page.getByLabel('Plaats', { exact: true }).fill('Amsterdam');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);

  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-06-15`);
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  const invoiceId = page.url().split('/').pop()!;
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
  await page.getByLabel('Aantal regel 1').fill('2');
  await page.getByLabel('Prijs regel 1').fill('100,00');
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByLabel('Omzetrekening regel 1').selectOption({ label: '8000 - Omzet' });
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toHaveText(`${YEAR}-0001`, { timeout: 20_000 });
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 242,00');

  // Import an invented ING CSV with the receipt of this invoice
  const csv = ingCsv('NL61TEST0009999999', [{ date: `${YEAR}-07-01`, amountCents: 24200, name: 'Klant BV', iban: 'NL91TEST0000000099', description: `Betaling factuur ${YEAR}-0001` }]);
  await importFile(page, 'ing.csv', 'text/csv', csv);
  await expect(page.getByTestId('count-new')).toHaveText('1');
  await expect(page.getByTestId('count-duplicate')).toHaveText('0');
  await expect(page.getByTestId('count-skipped')).toHaveText('0');
  await expect(page.getByTestId('bank-account')).toContainText('NL61TEST0009999999');
  await expect(page.getByTestId('unprocessed-count')).toHaveText('1 onverwerkt');

  // Process with the keyboard only (the file itself was chosen through the file input)
  await page.getByRole('button', { name: /Transacties verwerken/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/bank\/verwerken$/);
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  const suggestion = page.getByTestId('suggestion').first();
  await expect(suggestion).toContainText(`${YEAR}-0001`);
  await expect(suggestion).toContainText('het factuurnummer staat in de omschrijving');
  await expect(page.getByTestId('tx-amount')).toHaveText('EUR 242,00');

  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await page.keyboard.press('1');
  await expect(suggestion).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.');

  // The journal entry on the processed tab
  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line')).toHaveCount(2);
  expect(await journalLine(page, 'Bank')).toEqual({ debit: 'EUR 242,00', credit: '' });
  expect(await journalLine(page, 'Debiteuren')).toEqual({ debit: '', credit: 'EUR 242,00' });
  const rows = await ownerQuery<{ amount_cents: string }>(
    `select l.amount_cents::text as amount_cents from journal_lines l join journal_entries e on e.id = l.entry_id where e.source_type = 'bank_transaction' and e.administration_id = (select id from administrations where name = $1) order by l.amount_cents`,
    [administration],
  );
  expect(rows.map((r) => Number(r.amount_cents))).toEqual([-24200, 24200]);

  // The invoice is paid
  await page.goto(`/verkoop/${invoiceId}`);
  await expect(page.getByTestId('open-amount')).toHaveText('Betaald');
});

test('CAMT.053 import, duplicates, private booking with p and reversing', async ({ page }) => {
  await signUp(page);

  await importFile(page, 'ing-camt053.xml', 'application/xml', CAMT_FIXTURE);
  const inserted = Number(await page.getByTestId('count-new').textContent());
  expect(inserted).toBeGreaterThan(1);
  await expect(page.getByTestId('unprocessed-count')).toHaveText(`${inserted} onverwerkt`);

  // The same file again adds nothing
  await importFile(page, 'ing-camt053.xml', 'application/xml', CAMT_FIXTURE);
  await expect(page.getByTestId('count-new')).toHaveText('0');
  await expect(page.getByTestId('count-duplicate')).toHaveText(String(inserted));

  // Account settings
  await page.getByLabel('Naam', { exact: true }).fill('Zakelijk ING');
  await page.getByRole('button', { name: 'Instellingen opslaan' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Bankrekening opgeslagen.');

  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(inserted);
  await expect(page.getByTestId('key-legend')).toBeVisible();
  const first = page.getByTestId('tx-row').first();
  await expect(first).toHaveAttribute('aria-selected', 'true');
  const firstId = await first.getAttribute('data-tx-id');
  await expect(page.getByTestId('tx-detail')).toContainText('Zakelijk ING');

  // Navigation keys: down and up again, then private with p. Focus goes to the next transaction.
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('tx-row').nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('tx-counterparty')).toBeVisible();
  await page.keyboard.press('p');
  await expect(page.getByTestId('tx-row')).toHaveCount(inserted - 1);
  await expect(page.locator(`[data-tx-id="${firstId}"]`)).toHaveCount(0);
  await expect(page.getByTestId('tx-row').first()).toHaveAttribute('aria-selected', 'true');

  // Direct booking form with the keyboard: d, type to filter, Enter, Enter
  await expect(page.getByTestId('tx-detail')).not.toContainText('Laden...');
  await page.keyboard.press('d');
  await expect(page.getByTestId('direct-form')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('direct-form')).toHaveCount(0);

  // The private booking on the processed tab, and reversing it
  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line')).toHaveCount(2);
  await expect(page.getByTestId('journal-entry')).toContainText('Bank');
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await page.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(page.getByTestId('tx-empty')).toBeVisible();

  await page.getByRole('tab', { name: /Onverwerkt/ }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(inserted);
  await expect(page.locator(`[data-tx-id="${firstId}"]`)).toHaveCount(1);
});

test('booking rules: create, switch off, edit and delete', async ({ page }) => {
  await signUp(page);
  await page.goto('/bank/regels');
  await page.getByLabel('Naam', { exact: true }).fill('Cloudhost');
  await page.getByLabel('Waarde', { exact: true }).fill('Cloudhost Noord');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  const row = page.getByTestId('rule-row').filter({ hasText: 'Cloudhost' });
  await expect(row).toContainText('Aan');
  await row.getByRole('button', { name: 'Uitzetten' }).click();
  await expect(row).toContainText('Uit');
  await row.getByRole('button', { name: 'Wijzigen' }).click();
  await page.getByLabel('Naam', { exact: true }).fill('Cloudhost hosting');
  await page.getByRole('button', { name: 'Regel opslaan' }).click();
  await expect(page.getByTestId('rule-row').filter({ hasText: 'Cloudhost hosting' })).toHaveCount(1);
  await page.getByTestId('rule-row').getByRole('button', { name: 'Verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, verwijderen' }).click();
  await expect(page.getByTestId('rule-row')).toHaveCount(0);
});

test('direct booking with the keyboard: d, type to filter, Enter, Enter', async ({ page }) => {
  await signUp(page);
  const csv = ingCsv('NL61TEST0009999998', [{ date: `${YEAR}-03-05`, amountCents: -1000, name: 'Bank Kosten NV', iban: 'NL02TEST0000000077', description: 'Rekeninghouder pakket' }]);
  await importFile(page, 'ing.csv', 'text/csv', csv);
  await expect(page.getByTestId('count-new')).toHaveText('1');
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -10,00');
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
  await page.keyboard.type('bankkosten');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toBeVisible();

  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  expect(await journalLine(page, 'Bankkosten')).toEqual({ debit: 'EUR 10,00', credit: '' });
  expect(await journalLine(page, '1000 Bank')).toEqual({ debit: '', credit: 'EUR 10,00' });
});

test('direct booking books the highlighted VAT code, and nothing when no code matches', async ({ page }) => {
  await signUp(page);
  const csv = ingCsv('NL61TEST0009999996', [
    { date: `${YEAR}-03-05`, amountCents: -10900, name: 'Boekhandel', iban: 'NL02TEST0000000088', description: 'Vakboek' },
    { date: `${YEAR}-03-06`, amountCents: -12100, name: 'Opleider', iban: 'NL02TEST0000000099', description: 'Cursus' },
  ]);
  await importFile(page, 'ing.csv', 'text/csv', csv);
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  const vat = page.getByRole('combobox', { name: 'Btw-code' });
  const highlighted = page.getByRole('option', { selected: true });

  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -109,00');
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
  await page.keyboard.type('4600');
  // The pointer already rests where the list of VAT codes opens; that must not change the highlighted code
  const box = (await vat.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height + 20);
  await page.keyboard.press('Enter');
  await expect(vat).toBeFocused();
  await expect(highlighted).toHaveText('I21 - Inkoop 21%');
  await page.keyboard.press('ArrowDown');
  await expect(highlighted).toHaveText('I9 - Inkoop 9%');
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -121,00');
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
  await page.keyboard.type('4600');
  await page.keyboard.press('Enter');
  await expect(vat).toBeFocused();
  await page.keyboard.type('bestaat niet');
  await expect(page.getByText('Geen resultaten')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('direct-form')).toBeVisible();

  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  expect(await journalLine(page, 'Opleiding en vakliteratuur')).toEqual({ debit: 'EUR 100,00', credit: '' });
  expect(await journalLine(page, 'Te vorderen btw')).toEqual({ debit: 'EUR 9,00', credit: '' });
});

test('a VAT code that asks the VAT id of the customer is not offered for a receipt or in a rule (B245)', async ({ page }) => {
  await signUp(page);
  const csv = ingCsv('NL61TEST0009999995', [
    { date: `${YEAR}-03-05`, amountCents: 100_000, name: 'Kunde GmbH', iban: 'NL02TEST0000000088', description: 'Rechnung' },
    { date: `${YEAR}-03-06`, amountCents: -10_000, name: 'Cloud Ltd', iban: 'NL02TEST0000000099', description: 'Hosting' },
  ]);
  await importFile(page, 'ing.csv', 'text/csv', csv);
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  const vat = page.getByRole('combobox', { name: 'Btw-code' });
  const option = (code: string) => page.getByRole('option', { name: new RegExp(`^${code} - `) });

  await expect(page.getByTestId('tx-amount')).toHaveText('EUR 1.000,00');
  await page.keyboard.press('d');
  await expect(page.getByTestId('direct-invoice-codes')).toContainText('Maak dan een verkoopfactuur en koppel de ontvangst daaraan.');
  await vat.focus();
  await expect(option('V21')).toBeVisible();
  for (const code of ['VEUD', 'VVERL']) await expect(option(code)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Money going out keeps the codes for a service from abroad, without the text about an invoice.
  await page.getByTestId('tx-row').filter({ hasText: 'Cloud Ltd' }).click();
  await expect(page.getByTestId('tx-amount')).toHaveText('EUR -100,00');
  await page.getByRole('button', { name: /Direct boeken/ }).click();
  await expect(page.getByTestId('direct-form')).toBeVisible();
  await expect(page.getByTestId('direct-invoice-codes')).toHaveCount(0);
  await vat.focus();
  await expect(option('IEUD')).toBeVisible();

  await page.goto('/bank/regels');
  const codes = page.getByRole('combobox', { name: 'Btw-code' }).locator('option');
  await expect(codes.filter({ hasText: 'V21 - ' })).toHaveCount(1);
  await expect(codes.filter({ hasText: /VEUD|VVERL/ })).toHaveCount(0);
});

test('a rule from before with such a VAT code says what to do, is not booked, and keeps its code on the form until it is changed (B245)', async ({ page }) => {
  const administration = await signUp(page);
  await page.goto('/bank/regels');
  await page.getByLabel('Naam', { exact: true }).fill('Duitse klant');
  await page.getByLabel('Waarde', { exact: true }).fill('Kunde');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).selectOption({ label: '8000 - Omzet' });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  const row = page.getByTestId('rule-row').filter({ hasText: 'Duitse klant' });
  await expect(row).toHaveCount(1);
  const changed = await ownerQuery<{ id: string }>(
    `update booking_rules r set vat_code_id = c.id from vat_codes c, administrations a
      where a.name = $1 and r.administration_id = a.id and c.administration_id = a.id and c.code = 'VEUD' returning r.id`,
    [administration],
  );
  expect(changed).toHaveLength(1);

  await importFile(page, 'ing.csv', 'text/csv', ingCsv('NL61TEST0009999994', [{ date: `${YEAR}-03-05`, amountCents: 100_000, name: 'Kunde GmbH', iban: 'NL02TEST0000000088', description: 'Rechnung' }]));
  await page.getByRole('button', { name: /Transacties verwerken/ }).click();
  await expect(page.getByTestId('proposal-refusal')).toContainText('Dit voorstel kan niet worden geboekt. Btw-code VEUD vraagt het btw-id van de klant');
  await expect(page.getByTestId('rule-proposal')).not.toContainText('Enter boekt dit voorstel');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-sonner-toast]')).toContainText('Maak een verkoopfactuur');
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  // The direct form does not take the code over.
  await page.keyboard.press('d');
  await expect(page.getByRole('combobox', { name: 'Btw-code' })).not.toHaveValue(/VEUD/);

  await page.goto('/bank/regels');
  await row.getByRole('button', { name: 'Wijzigen' }).click();
  const code = page.getByRole('combobox', { name: 'Btw-code' });
  await expect(code.locator('option:checked')).toHaveText('VEUD - Verkoop diensten EU, btw verlegd');
  await expect(page.getByText('Maak een verkoopfactuur voor deze klant')).toBeVisible();
  await page.getByRole('button', { name: 'Regel opslaan' }).click();
  await expect(page.getByTestId('form-error')).toContainText('btw-id van de klant');
  await code.selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByRole('button', { name: 'Regel opslaan' }).click();
  await expect(row).toContainText('(V21)');
});

test('a rule proposes, "Bevestig alle voorstellen" books with the VAT warning, and an account can be archived', async ({ page }) => {
  await signUp(page);
  await page.goto('/bank/regels');
  await page.getByLabel('Naam', { exact: true }).fill('Hosting');
  await page.getByLabel('Waarde', { exact: true }).fill('Cloudhost');
  await page.getByRole('combobox', { name: 'Grootboekrekening' }).selectOption({ label: '4220 - Hosting en domeinen' });
  await page.getByRole('combobox', { name: 'Btw-code' }).selectOption({ label: 'I21 - Inkoop 21%' });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByTestId('rule-row').filter({ hasText: 'Hosting' })).toHaveCount(1);

  const csv = ingCsv('NL61TEST0009999997', [
    { date: `${YEAR}-02-01`, amountCents: -1210, name: 'Cloudhost Noord B.V.', iban: 'NL02TEST0000000055' },
    { date: `${YEAR}-02-02`, amountCents: -999, name: 'Iemand anders', iban: 'NL02TEST0000000056' },
  ]);
  await importFile(page, 'ing.csv', 'text/csv', csv);
  await expect(page.getByTestId('count-new')).toHaveText('2');
  await page.goto('/bank');
  await page.getByRole('button', { name: 'Bevestig alle voorstellen' }).click();
  await page.getByRole('button', { name: 'Ja, boek alles' }).click();
  const result = page.getByTestId('confirm-all-result');
  await expect(result).toContainText('1 transactie geboekt.');
  await expect(page.getByTestId('confirm-all-warnings')).toContainText('Btw geboekt zonder factuur of bon');
  await expect(page.getByTestId('unprocessed-count')).toHaveText('1 onverwerkt');

  page.once('dialog', (d) => void d.accept());
  await page.getByTestId('bank-account').getByRole('button', { name: 'Archiveren' }).click();
  await expect(page.getByTestId('bank-account')).toHaveCount(0);
  await page.getByTestId('archived-account').getByRole('button', { name: 'Terugzetten' }).click();
  await expect(page.getByTestId('bank-account')).toHaveCount(1);
  await expect(page.getByTestId('archived-account')).toHaveCount(0);
});

test('a key pressed at the moment a transaction appears counts', async ({ page }) => {
  await signUp(page);
  await importFile(page, 'ing-camt053.xml', 'application/xml', CAMT_FIXTURE);
  await page.goto('/bank/verwerken');
  await expect(page.getByTestId('tx-counterparty')).toBeVisible();

  // Press d in the same task as the one that puts the next transaction on screen, sooner than anyone can.
  await page.evaluate(() => {
    const shown = () => document.querySelector('[data-testid="tx-counterparty"]');
    let gone = false;
    const observer = new MutationObserver(() => {
      if (!shown()) gone = true;
      else if (gone) {
        observer.disconnect();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('direct-form')).toBeVisible();
});

test('a payment from a csv and a CAMT file: the round points at it, and marked as a duplicate it does not count', async ({ page }) => {
  const administration = await signUp(page);
  const account = 'NL61TEST0009999999';
  const payment = { date: `${YEAR}-02-03`, amountCents: -2500, name: 'Cloudhost Noord', description: 'Hosting februari' };
  // The CAMT file does not give the IBAN, so the import cannot see that it is the same payment.
  await importFile(page, 'feb.csv', 'text/csv', ingCsv(account, [{ ...payment, iban: 'NL02XBNK0000000001' }], 0));
  await importFile(page, 'feb.xml', 'application/xml', camtBytes({ account, from: `${YEAR}-02-01`, to: `${YEAR}-02-28`, openingCents: 0, txs: [payment] }));
  await expect(page.getByTestId('unprocessed-count')).toHaveText('2 onverwerkt');

  await page.goto('/bank/bijwerken');
  const mismatch = page.getByTestId('round-mismatch');
  await expect(mismatch).toContainText('Er staat misschien 1 transactie dubbel in. Kijk daar eerst naar.');
  await expect(mismatch).not.toContainText('Er mist iets');
  await mismatch.getByRole('link').click();

  // The link opens the one that was stored later.
  const rows = page.getByTestId('tx-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(rows.nth(1).getByTestId('duplicate-label')).toHaveText('Mogelijk dubbel');
  await expect(rows.nth(0).getByTestId('duplicate-label')).toHaveCount(0);
  await expect(page.getByTestId('possible-duplicate')).toContainText(`Cloudhost Noord, Hosting februari van 03-02-${YEAR}, EUR -25,00 (nog niet geboekt)`);
  await page.getByRole('button', { name: 'Markeer als dubbel' }).click();
  await expect(page.getByTestId('duplicate-form')).toContainText(`Is dit dezelfde betaling als Cloudhost Noord, Hosting februari van 03-02-${YEAR}, EUR -25,00?`);
  await expect(page.getByTestId('duplicate-final')).toHaveCount(0);
  await page.getByRole('button', { name: 'Annuleren' }).click();
  await expect(page.getByTestId('duplicate-form')).toHaveCount(0);
  await page.getByRole('button', { name: 'Markeer als dubbel' }).click();
  await page.getByRole('button', { name: 'Ja, het is een dubbele' }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Bank, nog 1 te verwerken' })).toBeVisible();

  await page.goto('/bank/bijwerken');
  await expect(page.getByTestId('round-balance')).toHaveText('Saldo klopt');
  await expect(mismatch).toHaveCount(0);

  // It is kept among the processed ones, and can come back.
  await page.goto('/bank/verwerken');
  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByTestId('duplicate-label')).toHaveText('Dubbel, telt niet mee');
  await expect(page.getByTestId('tx-duplicate')).toContainText('Deze transactie telt niet mee: ze is een dubbele van Cloudhost Noord');
  await page.getByRole('button', { name: 'Toch niet dubbel' }).click();
  await expect(page.getByTestId('tx-empty')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bank, nog 2 te verwerken' })).toBeVisible();

  // In a closed year the mark cannot go again, and the screen says so beforehand.
  await ownerQuery("insert into period_locks (administration_id, kind, start_date, end_date) select id, 'full', $2, $3 from administrations where name = $1", [administration, `${YEAR}-01-01`, `${YEAR}-02-28`]);
  await page.goto('/bank/verwerken');
  await rows.nth(1).click();
  await page.getByRole('button', { name: 'Markeer als dubbel' }).click();
  await expect(page.getByTestId('duplicate-final')).toContainText('Dit is definitief');
  await page.getByRole('button', { name: 'Ja, het is een dubbele' }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(page.getByTestId('tx-duplicate')).toContainText('De markering kan er niet meer af');
  await expect(page.getByRole('button', { name: 'Toch niet dubbel' })).toHaveCount(0);
});

test('without a hint the user chooses the other transaction and marks this one as a duplicate', async ({ page }) => {
  await signUp(page);
  const account = 'NL61TEST0009999999';
  const payment = { date: `${YEAR}-02-03`, amountCents: -2500, name: 'Cloudhost Noord', description: 'Hosting februari' };
  // Both files give an IBAN, and another one: the import sees two payments.
  await importFile(page, 'een.csv', 'text/csv', ingCsv(account, [{ ...payment, iban: 'NL02XBNK0000000001' }, { ...payment, date: `${YEAR}-02-04`, name: 'Bakker Zuid' }], 0));
  await importFile(page, 'twee.csv', 'text/csv', ingCsv(account, [{ ...payment, name: 'Cloudhost', iban: 'NL02XBNK0000000002' }], 0));

  await page.goto('/bank/verwerken');
  const rows = page.getByTestId('tx-row');
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId('duplicate-label')).toHaveCount(0);
  const start = page.getByRole('button', { name: 'Dit is een dubbele' });
  // The only payment of its day has nothing to choose from.
  await rows.nth(2).click();
  await expect(page.getByTestId('tx-counterparty')).toHaveText('Bakker Zuid');
  await expect(start).toHaveCount(0);

  await rows.nth(1).click();
  await expect(page.getByTestId('possible-duplicate')).toHaveCount(0);
  await start.click();
  const choice = page.getByTestId('duplicate-candidates');
  await expect(choice).toBeFocused();
  await expect(choice).toContainText('Het kunnen ook twee echte betalingen zijn');
  const candidate = page.getByTestId('duplicate-candidate');
  await expect(candidate).toHaveCount(1);
  await expect(candidate).toContainText('Cloudhost Noord, Hosting februari');
  await expect(candidate).toContainText('NL02XBNK0000000001 · nog niet geboekt · uit een ander bestand (een.csv)');
  // Escape goes back, and while the question is open no key books.
  await page.keyboard.press('Escape');
  await expect(choice).toHaveCount(0);
  await start.click();
  await candidate.click();
  const question = page.getByTestId('duplicate-form');
  await expect(question).toBeFocused();
  await expect(question).toContainText(`Is dit dezelfde betaling als Cloudhost Noord, Hosting februari van 03-02-${YEAR}, EUR -25,00?`);
  await page.keyboard.press('p');
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Ja, het is een dubbele' }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole('heading', { name: 'Bank, nog 2 te verwerken' })).toBeVisible();

  await page.getByRole('tab', { name: 'Verwerkt', exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('tx-duplicate')).toContainText('ze is een dubbele van Cloudhost Noord, Hosting februari');
});

test('a payment that is booked twice: the round and the transaction say so, and reversed it can be marked', async ({ page }) => {
  await signUp(page);
  const account = 'NL61TEST0009999999';
  const payment = { date: `${YEAR}-02-03`, amountCents: -2500, name: 'Cloudhost Noord', description: 'Hosting februari' };
  await importFile(page, 'feb.csv', 'text/csv', ingCsv(account, [{ ...payment, iban: 'NL02XBNK0000000001' }], 0));
  await importFile(page, 'feb.xml', 'application/xml', camtBytes({ account, from: `${YEAR}-02-01`, to: `${YEAR}-02-28`, openingCents: 0, txs: [payment] }));
  await page.goto('/bank/verwerken');
  const rows = page.getByTestId('tx-row');
  await expect(rows).toHaveCount(2);
  for (const left of [1, 0]) {
    await page.getByRole('button', { name: /^Privé/ }).click();
    await expect(rows).toHaveCount(left);
  }

  await page.goto('/bank/bijwerken');
  const mismatch = page.getByTestId('round-mismatch');
  await expect(mismatch).toContainText('Er is misschien 1 betaling twee keer geboekt. Kijk daar eerst naar.');
  await expect(mismatch).not.toContainText('Er mist iets');
  await expect(mismatch).not.toContainText('dubbel in');
  await mismatch.getByRole('link').click();

  // The link opens the one that was stored later, among the processed ones.
  await expect(page.getByRole('tab', { name: 'Verwerkt', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId('duplicate-label')).toHaveText('Mogelijk dubbel geboekt');
  const notice = page.getByTestId('booked-twice');
  await expect(notice).toContainText('Deze betaling lijkt twee keer te zijn ingelezen en geboekt.');
  await expect(notice).toContainText('Boek deze boeking dan tegen.');
  await expect(page.getByRole('button', { name: 'Markeer als dubbel' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Dit is een dubbele' })).toHaveCount(0);
  const later = page.url();

  // To the other one, which has the IBAN and no notice of its own, and back.
  await notice.getByRole('link').click();
  await expect(page.getByTestId('tx-detail')).toContainText('NL02XBNK0000000001');
  expect(page.url()).not.toBe(later);
  await expect(page.getByTestId('journal-entry')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.goBack();
  await expect(notice).toBeVisible();

  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await page.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('duplicate-label')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Onverwerkt', exact: true }).click();
  await expect(page.getByTestId('possible-duplicate')).toContainText('(geboekt)');
  await page.getByRole('button', { name: 'Markeer als dubbel' }).click();
  await page.getByRole('button', { name: 'Ja, het is een dubbele' }).click();
  await expect(page.getByTestId('tx-empty')).toBeVisible();
  await page.goto('/bank/bijwerken');
  await expect(page.getByTestId('round-balance')).toHaveText('Saldo klopt');
  await expect(mismatch).toHaveCount(0);
});
