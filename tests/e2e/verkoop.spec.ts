import { type Page, expect, test } from '@playwright/test';
import { invite, invitedPerson, joinWithNewPasskey, newOwner, newPerson } from './access';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// From draft to final sales invoice through the UI: company data, contact, one line of 2 x EUR 100,00 at 21%,
// the journal entry in the UI and in the database, the PDF, and the credit note that mirrors it.

const YEAR = new Date().getFullYear();

/** Debit and credit cell texts of the journal line whose account name contains `account`. */
async function journalLine(page: Page, account: string): Promise<{ debit: string; credit: string }> {
  const row = page.getByTestId('journal-entry').getByTestId('journal-line').filter({ hasText: account });
  await expect(row).toHaveCount(1);
  const cells = row.getByRole('cell');
  return { debit: ((await cells.nth(1).textContent()) ?? '').trim(), credit: ((await cells.nth(2).textContent()) ?? '').trim() };
}

async function journalSums(invoiceId: string): Promise<{ total: number; amounts: number[] }> {
  const rows = await ownerQuery<{ amount_cents: string }>(
    `select l.amount_cents::text as amount_cents from journal_lines l join journal_entries e on e.id = l.entry_id where e.sales_invoice_id = $1 order by l.amount_cents`,
    [invoiceId],
  );
  const amounts = rows.map((r) => Number(r.amount_cents));
  return { total: amounts.reduce((a, b) => a + b, 0), amounts };
}

test('sales invoice from draft to final with journal entry, pdf and credit note', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  // Company data
  await page.goto('/instellingen');
  await page.getByLabel('Adres', { exact: true }).fill('Dorpsstraat 1');
  await page.getByLabel('Postcode', { exact: true }).fill('1234 AB');
  await page.getByLabel('Plaats', { exact: true }).fill('Utrecht');
  await page.getByLabel('KVK-nummer').fill('12345678');
  await page.getByLabel('Btw-id').fill('NL123456789B01');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success').first()).toHaveText('Bedrijfsgegevens opgeslagen.');

  // Contact with address
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByLabel('Adres', { exact: true }).fill('Kerkstraat 2');
  await page.getByLabel('Postcode', { exact: true }).fill('5678 CD');
  await page.getByLabel('Plaats', { exact: true }).fill('Amsterdam');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  await expect(page.getByRole('link', { name: 'Klant BV' })).toBeVisible();

  // Draft invoice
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
  await expect(page.getByTestId('total-subtotal')).toHaveText('EUR 200,00');
  await expect(page.getByTestId('total-vat')).toHaveText('EUR 42,00');
  await expect(page.getByTestId('total-total')).toHaveText('EUR 242,00');

  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');

  // Finalize, with confirmation. The company has no IBAN yet: that is allowed, but not without a word.
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('confirm-finalize')).toContainText('Er staat geen IBAN op deze factuur');
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toHaveText(`${YEAR}-0001`, { timeout: 20_000 });

  // Journal entry in the UI
  await expect(page.getByTestId('journal-entry').getByTestId('journal-line')).toHaveCount(3);
  expect(await journalLine(page, 'Debiteuren')).toEqual({ debit: 'EUR 242,00', credit: '' });
  expect(await journalLine(page, 'Omzet')).toEqual({ debit: '', credit: 'EUR 200,00' });
  expect(await journalLine(page, 'Te betalen btw')).toEqual({ debit: '', credit: 'EUR 42,00' });
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 242,00');

  // Journal entry in the database: balanced, exactly these amounts
  const original = await journalSums(invoiceId);
  expect(original.total).toBe(0);
  expect(original.amounts).toEqual([-20000, -4200, 24200]);

  // PDF with the cookies of the page
  const pdf = await page.request.get(`/verkoop/${invoiceId}/pdf`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()['content-type']).toContain('application/pdf');
  expect((await pdf.body()).subarray(0, 4).toString('latin1')).toBe('%PDF');

  // Credit note
  await page.getByRole('button', { name: 'Creditfactuur maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  await expect(page).not.toHaveURL(new RegExp(invoiceId));
  const creditId = page.url().split('/').pop()!;
  await expect(page.getByTestId('credited-invoice')).toContainText(`Creditering van factuur ${YEAR}-0001`);
  await expect(page.getByTestId('total-total')).toHaveText('EUR -242,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('confirm-finalize')).toBeVisible();
  await expect(page.getByTestId('confirm-finalize')).not.toContainText('IBAN');
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toHaveText(`${YEAR}-0002`, { timeout: 20_000 });

  // Mirror image
  expect(await journalLine(page, 'Debiteuren')).toEqual({ debit: '', credit: 'EUR 242,00' });
  expect(await journalLine(page, 'Omzet')).toEqual({ debit: 'EUR 200,00', credit: '' });
  expect(await journalLine(page, 'Te betalen btw')).toEqual({ debit: 'EUR 42,00', credit: '' });
  const credit = await journalSums(creditId);
  expect(credit.total).toBe(0);
  expect(credit.amounts).toEqual([-24200, 4200, 20000]);

  // The original is settled
  await page.goto(`/verkoop/${invoiceId}`);
  await expect(page.getByTestId('open-amount')).toHaveText('Betaald');
  await page.goto('/verkoop');
  const originalRow = page.getByTestId('invoice-list').getByRole('row').filter({ hasText: `${YEAR}-0001` });
  await expect(originalRow).toContainText('Betaald');
  await expect(originalRow).toContainText('EUR 242,00');
  await expect(page.getByTestId('invoice-list').getByRole('row').filter({ hasText: `${YEAR}-0002` })).toContainText('EUR -242,00');
});

test('the warning without an IBAN says where this user can add it, and is not there with one in the footer', async ({ page, browser }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  const draft = page.url();
  const confirm = page.getByTestId('confirm-finalize');

  // The field is on this screen as long as the company details are asked here.
  await expect(page.getByTestId('seller-details')).toBeVisible();
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(confirm).toContainText('Vul het dan hierboven in bij Jouw gegevens op de factuur.');

  await ownerQuery("update administrations set kvk_number = '12345678', vat_id = 'NL123456789B01', address_line1 = 'Teststraat 1', postal_code = '1234 AB', city = 'Utrecht' where name = $1", [administration]);
  await page.goto(draft);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(confirm).toContainText('vul het IBAN in bij Instellingen.');

  // A bookkeeper can make the invoice final, but not change the company details.
  const person = await invite(page, invitedPerson('Bea Boekhouder'));
  const bookkeeper = await newPerson(browser);
  await joinWithNewPasskey(bookkeeper, person.path, administration);
  await bookkeeper.goto(draft);
  await bookkeeper.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(bookkeeper.getByTestId('confirm-finalize')).toContainText('vraag de eigenaar om het IBAN in te vullen');
  await bookkeeper.context().close();

  await ownerQuery("update administrations set invoice_footer = 'Betaal op NL91 ABNA 0417 1643 00 t.n.v. Test' where name = $1", [administration]);
  await page.goto(draft);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(confirm).toBeVisible();
  await expect(confirm).not.toContainText('IBAN');
});

test('settings, ledger schema, products and the refusal of a draft without lines', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  // Numbering: the example follows the format and the next number is editable before the first invoice
  await page.goto('/instellingen');
  await expect(page.getByLabel('Eerstvolgend nummer')).toBeEnabled();
  await page.getByLabel('Nummerformaat').fill('F{jjjj}-{nnnn}');
  await page.getByLabel('Eerstvolgend nummer').fill('7');
  await page.getByRole('button', { name: 'Nummering opslaan' }).click();
  await expect(page.getByTestId('next-invoice-number')).toHaveText(`F${YEAR}-0007`);

  // Ledger account: add, rename, archive, delete
  await page.goto('/instellingen/grootboekschema');
  await page.getByLabel('Code').fill('8777');
  await page.getByLabel('Naam', { exact: true }).fill('Testomzet');
  await page.getByLabel('Type').selectOption({ label: 'Opbrengsten' });
  await page.getByRole('button', { name: 'Rekening toevoegen' }).click();
  const row = page.getByTestId('ledger-account').filter({ hasText: '8777' });
  await expect(row).toContainText('Testomzet');
  await row.getByRole('button', { name: 'Archiveren' }).click();
  await expect(row).toContainText('Gearchiveerd');
  await row.getByRole('button', { name: 'Verwijderen' }).click();
  await expect(row).toHaveCount(0);

  // Product
  await page.goto('/producten/nieuw');
  await page.getByLabel('Naam').fill('Uurtarief');
  await page.getByLabel('Prijs (EUR)').fill('85,00');
  await page.getByRole('button', { name: 'Product aanmaken' }).click();
  await expect(page).toHaveURL(/\/producten$/);
  await expect(page.getByRole('row').filter({ hasText: 'Uurtarief' })).toContainText('EUR 85,00');

  // A draft without lines is refused with the messages of the service
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Tweede klant');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Tweede klant' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('form-error')).toBeVisible();
  await expect(page.getByTestId('invoice-lines')).toBeVisible();
  await page.getByRole('button', { name: 'Concept verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, concept verwijderen' }).click();
  await expect(page).toHaveURL(/\/verkoop$/);
});

test('an outdated draft screen does not overwrite a newer change', async ({ page, context }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);

  // A second tab saves the delivery date, twice: its own saves do not count as someone else's change.
  const other = await context.newPage();
  await other.goto(page.url());
  await other.getByLabel('Leverdatum').fill(`${YEAR}-06-10`);
  await other.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(other.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await other.getByLabel('Referentie').fill('PO-1');
  await other.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(other.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await other.close();

  // The first tab still shows the old draft: saving is refused, reloading shows the newer one.
  await page.getByLabel('Notities').fill('Oud scherm');
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-error')).toContainText('intussen');
  await page.getByRole('button', { name: 'Nieuwste versie laden' }).click();
  await expect(page.getByLabel('Leverdatum')).toHaveValue(`${YEAR}-06-10`);
  await expect(page.getByLabel('Referentie')).toHaveValue('PO-1');
  await expect(page.getByLabel('Notities')).toHaveValue('');
  // Right after the reload: the fields only accept input once it would really be saved.
  await page.getByLabel('Notities').fill('Nieuw scherm');
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  const stored = await ownerQuery(`select delivery_date::text as delivery_date, reference, notes from sales_invoices where id = $1`, [page.url().split('/').pop()]);
  expect(stored).toEqual([{ delivery_date: `${YEAR}-06-10`, reference: 'PO-1', notes: 'Nieuw scherm' }]);
});
