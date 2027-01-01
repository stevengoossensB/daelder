import { type Page, expect, test } from './test';
import { draftInvoice, prepareInvoicing } from './bookkeeping';
import { invite, invitedPerson, joinWithNewPasskey, newOwner, newPerson } from './access';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';
import { shot } from './mail/helpers';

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

  // Without a mail server there is nothing to mail with, also for who knows the address.
  await expect(page.getByText('Pdf bekijken', { exact: true })).toBeVisible();
  await expect(page.getByText('Mailen', { exact: true })).toHaveCount(0);
  await page.goto(`/verkoop/${invoiceId}/mailen`);
  await expect(page.getByText('Facturen mailen staat op deze installatie niet aan.')).toBeVisible();
  await expect(page.getByTestId('mail-form')).toHaveCount(0);
  await page.goto(`/verkoop/${invoiceId}`);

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

  // The QR code is off until somebody turns it on; without an IBAN there is nothing to pay to
  await expect(page.getByLabel('QR-code om te betalen')).not.toBeChecked();
  await expect(page.getByText('anders komt er geen code op de factuur')).toBeVisible();
  await page.getByLabel('QR-code om te betalen').check();
  await page.getByLabel('BIC', { exact: true }).fill('ABNANL2');
  await page.getByRole('button', { name: 'Factuurinstellingen opslaan' }).click();
  await expect(page.getByText('Een BIC heeft 8 of 11 tekens')).toBeVisible();
  await page.getByLabel('BIC', { exact: true }).fill('abna nl 2a');
  await page.getByLabel('Naam van de bank').fill('Voorbeeldbank');
  await page.getByRole('button', { name: 'Factuurinstellingen opslaan' }).click();
  await expect(page.getByText('Factuurinstellingen opgeslagen.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('QR-code om te betalen')).toBeChecked();
  await expect(page.getByLabel('BIC', { exact: true })).toHaveValue('ABNANL2A');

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
  // One language: nothing to choose (B215)
  await expect(page.getByLabel('Referentie')).toBeVisible();
  await expect(page.getByLabel('Taal van de factuur')).toHaveCount(0);
  await ownerQuery("update administrations set invoice_languages = '{en}' where name = $1", [administration]);
  await page.reload();
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('form-error')).toBeVisible();
  await expect(page.getByTestId('invoice-lines')).toBeVisible();

  // Placeholders: the filled-in text follows the invoice date, a typing error is named
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Hosting {maand} {mand}');
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-01-15`);
  await expect(page.locator('#line-0-description-filled')).toHaveText(`Op de factuur: Hosting januari ${YEAR} {mand}`);
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-02-15`);
  await expect(page.locator('#line-0-description-filled')).toContainText(`februari ${YEAR}`);
  await expect(page.getByTestId('unknown-placeholders')).toContainText('{mand}');
  await page.getByLabel('Taal van de factuur').selectOption({ label: 'Engels' });
  await expect(page.locator('#line-0-description-filled')).toContainText(`February ${YEAR}`);
  await page.getByLabel('Omschrijving regel 1').fill('Hosting');
  await expect(page.locator('#line-0-description-filled')).toHaveCount(0);
  await expect(page.getByTestId('unknown-placeholders')).toHaveCount(0);
  await page.getByRole('button', { name: 'Concept verwijderen' }).click();
  await page.getByRole('button', { name: 'Ja, concept verwijderen' }).click();
  await expect(page).toHaveURL(/\/verkoop$/);
});

test('an owner adds a language for invoices, uses it for a customer and turns it off again', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  // Only Dutch: no language to choose anywhere.
  await page.goto('/contacten/nieuw');
  await expect(page.getByLabel('Bedrijfsnaam')).toBeVisible();
  await expect(page.getByLabel('Taal van facturen')).toHaveCount(0);

  await page.goto('/instellingen');
  const languages = page.getByTestId('invoice-languages');
  await expect(languages.getByRole('textbox')).toHaveCount(0);
  await languages.getByLabel('Nieuwe taal').selectOption({ label: 'Duits' });
  await languages.getByRole('button', { name: 'Taal toevoegen' }).click();
  await expect(languages.getByTestId('form-success')).toContainText('Duits staat aan.');
  // What was typed and not saved is kept when another language is added.
  await languages.getByLabel('Duits: voettekst op facturen').fill('Danke');
  await languages.getByLabel('Nieuwe taal').selectOption({ label: 'Frans' });
  await languages.getByRole('button', { name: 'Taal toevoegen' }).click();
  await expect(languages.getByTestId('form-success')).toContainText('Frans staat aan.');
  await page.reload();
  await expect(languages.getByLabel('Duits: voettekst op facturen')).toHaveValue('Danke');
  await expect(languages.getByLabel('Frans: voettekst op facturen')).toHaveValue('');
  await shot(page, 'talen');

  await page.goto('/contacten/nieuw');
  await expect(page.getByLabel('Taal van facturen').locator('option')).toHaveText(['Nederlands', 'Duits', 'Frans']);
  await page.getByLabel('Bedrijfsnaam').fill('Kunde GmbH');
  await page.getByLabel('Taal van facturen').selectOption({ label: 'Duits' });
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/);
  const [contact] = await ownerQuery<{ id: string }>('select c.id from contacts c join administrations a on a.id = c.administration_id where a.name = $1', [administration]);

  await page.goto('/instellingen');
  await expect(languages.getByLabel('Duits: voettekst op facturen')).toHaveValue('Danke');
  // What another tab did meanwhile stays.
  await ownerQuery(`update administrations set invoice_languages = '{en,de,fr}', invoice_footers = invoice_footers || '{"fr": "Merci"}' where name = $1`, [administration]);
  await languages.getByRole('button', { name: 'Duits uitzetten' }).click();
  await expect(languages.getByTestId('form-success')).toContainText('Duits staat uit.');
  await expect(languages.getByLabel('Engels: voettekst op facturen')).toBeVisible();
  await expect(languages.getByLabel('Frans: voettekst op facturen')).toHaveValue('Merci');
  await expect(languages.getByLabel('Duits: voettekst op facturen')).toHaveCount(0);
  await page.goto(`/contacten/${contact!.id}`);
  await expect(page.getByLabel('Taal van facturen').locator('option')).toHaveText(['Nederlands', 'Engels', 'Duits (staat uit)', 'Frans']);
  await expect(page.getByText('Nieuwe facturen zijn in het Nederlands.')).toBeVisible();
  await shot(page, 'contact-taal-uit');
});

test('customers and products get a number, also the ones that were there', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const addContact = async (name: string) => {
    await page.goto('/contacten/nieuw');
    await page.getByLabel('Bedrijfsnaam').fill(name);
    await page.getByRole('button', { name: 'Contact aanmaken' }).click();
    await expect(page).toHaveURL(/\/contacten$/);
  };
  await addContact('Eerste BV');
  await expect(page.getByRole('columnheader', { name: 'Nummer' })).toHaveCount(0);

  await page.goto('/instellingen');
  const customers = page.getByTestId('customer-numbering');
  await customers.getByLabel('Nieuwe klanten krijgen een nummer').check();
  await customers.getByLabel('Eerste nummer').fill('0100');
  await customers.getByRole('button', { name: 'Klantnummers opslaan' }).click();
  await expect(page.getByTestId('next-customer-number')).toHaveText('K0100');
  await customers.getByRole('button', { name: '1 klant zonder nummer nummeren' }).click();
  await expect(customers.getByText('1 klant heeft nu een nummer.')).toBeVisible();
  await expect(page.getByTestId('next-customer-number')).toHaveText('K0101');
  const products = page.getByTestId('product-numbering');
  await products.getByLabel('Nieuwe producten krijgen een nummer').check();
  await products.getByRole('button', { name: 'Productnummers opslaan' }).click();
  await expect(page.getByTestId('next-product-number')).toHaveText('P001');

  await addContact('Tweede BV');
  await expect(page.getByRole('row').filter({ hasText: 'Eerste BV' })).toContainText('K0100');
  await expect(page.getByRole('row').filter({ hasText: 'Tweede BV' })).toContainText('K0101');
  await page.getByLabel('Zoeken').fill('k0101');
  await page.getByRole('button', { name: 'Zoeken' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Eerste BV' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Tweede BV' }).click();
  await expect(page).toHaveURL(/\/contacten\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  // A click before the page is active sends the form the browser's own way.
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Klantnummer').fill('k0100');
  await page.getByRole('button', { name: 'Contact opslaan' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Dit klantnummer is al in gebruik.');

  await page.goto('/producten/nieuw');
  await page.getByLabel('Naam').fill('Uurtarief');
  await page.getByLabel('Prijs (EUR)').fill('85,00');
  await page.getByRole('button', { name: 'Product aanmaken' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Uurtarief' })).toContainText('P001');
  await page.goto('/verkoop/nieuw');
  await expect(page.getByLabel('Klant').getByRole('option', { name: 'Eerste BV (K0100)' })).toBeAttached();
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

test('before an invoice is final, it says in which quarter late VAT goes (B232, B250) and that a VAT id is of another country (B234)', async ({ page, context }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await prepareInvoicing(page);
  const year = YEAR - 1;
  const late = page.getByTestId('confirm-notice');
  const start = `Deze factuur is te laat: bij een levering op 10-01-${year} moest hij uiterlijk op 15-02-${year} zijn verstuurd.`;

  // The first quarter is open: the VAT goes there. The text follows the dates as they are typed.
  await draftInvoice(page, `${year}-04-02`);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('confirm-finalize')).toBeVisible();
  await expect(late).toHaveCount(0);
  await page.getByLabel('Leverdatum').fill(`${year}-01-10`);
  await expect(late).toHaveText(`${start} De btw komt daarom in het eerste kwartaal van ${year}, niet in het tweede kwartaal van ${year}.`);
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toHaveText(`${year}-0001`, { timeout: 20_000 });
  await expect(page.getByTestId('vat-date')).toHaveText(`15-02-${year}`);

  // The quarter is closed in another tab while the second draft is open: what was confirmed no longer holds.
  await draftInvoice(page, `${year}-04-02`);
  await page.getByLabel('Leverdatum').fill(`${year}-01-10`);
  const other = await context.newPage();
  await other.goto(`/rapporten/periodes?jaar=${year}`);
  await other.getByTestId('close-quarter-1').click();
  await other.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(other.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await other.close();
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('form-error')).toContainText('intussen een btw-kwartaal afgesloten', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Nieuwste versie laden' }).click();
  await expect(page.getByLabel('Leverdatum')).toHaveValue(`${year}-01-10`);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(late).toHaveText(
    `${start} De btw hoort in het eerste kwartaal van ${year}, en die aangifte is al afgesloten. Definitief maken boekt daarom een correctie op die aangifte. Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.`,
  );
  await shot(page, 'late-factuur');
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toHaveText(`${year}-0002`, { timeout: 20_000 });
  await expect(page.getByTestId('vat-correction-note')).toHaveText(`Correctie op de btw-aangifte over Q1 ${year}`);
  await expect(page.getByTestId('vat-date')).toHaveCount(0);

  // A customer in Germany with a French VAT id.
  await page.goto('/contacten');
  await page.getByRole('link', { name: 'Klant BV' }).click();
  await page.getByLabel('Land', { exact: true }).fill('DE');
  await page.getByLabel('Btw-id').fill('FR12345678901');
  await page.getByRole('button', { name: 'Contact opslaan' }).click();
  await expect(page.getByTestId('form-success')).toBeVisible();
  await draftInvoice(page, `${year}-10-02`);
  await page.getByLabel('Btw-code regel 1').selectOption({ label: 'VEUD - Verkoop diensten EU, btw verlegd' });
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('confirm-notice')).toHaveText('Het btw-id van de klant begint met FR, maar de klant zit in Duitsland. In de ICP-opgave komt het btw-id FR12345678901. Controleer of dat klopt.');
  await shot(page, 'btw-id-ander-land');
});
