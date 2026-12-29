import { expect, test } from '@playwright/test';
import { FAKE_PEPPYRUS_PORT } from '../../playwright.config';
import { PEPPYRUS_KEY, startFakePeppyrus } from '../helpers/fake-peppyrus';
import { ublBytes } from '../helpers/ubl';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// docs/beslissingen-belgie.md BE67: connect Peppyrus, send an invoice once, and receive one.

test('a Belgian company sends and receives through Peppol', async ({ page }) => {
  test.setTimeout(120_000);
  const fake = await startFakePeppyrus(FAKE_PEPPYRUS_PORT);
  try {
    const { registrationPath } = createUserWithAdministration();
    await addVirtualAuthenticator(page);
    await page.goto(registrationPath);
    await page.getByRole('button', { name: /passkey/i }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
    await page.getByRole('button', { name: /passkey/i }).click();
    await expect(page).toHaveURL(/\/start$/, { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Land van je boekhouding').selectOption({ label: 'België' });
    await page.getByRole('radio', { name: 'Ja, per kwartaal' }).check();
    await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
    await expect(page.getByTestId('administration-name')).toBeVisible({ timeout: 30_000 });

    await page.goto('/contacten/nieuw');
    await page.waitForLoadState('networkidle');
    for (const [label, value] of Object.entries({ Bedrijfsnaam: 'Klant BV', Adres: 'Kerkstraat 2', Postcode: '9000', Plaats: 'Gent', 'Btw-nummer': 'BE0876543270' })) await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole('button', { name: 'Contact aanmaken' }).click();
    await expect(page).toHaveURL(/\/contacten$/, { timeout: 30_000 });
    await page.goto('/verkoop/nieuw');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
    await page.getByRole('button', { name: 'Concept maken' }).click();
    const details = page.getByTestId('seller-details');
    await expect(details).toBeVisible({ timeout: 30_000 });
    for (const [label, value] of Object.entries({ Ondernemingsnummer: '0999999922', 'Btw-nummer': 'BE0999999922', Adres: 'Teststraat 1', Postcode: '2000', Plaats: 'Antwerpen', IBAN: 'BE68539007547034', 'E-mailadres': 'info@example.test' })) await details.getByLabel(label, { exact: true }).fill(value);
    await details.getByRole('button', { name: 'Gegevens opslaan' }).click();
    await expect(details).toHaveCount(0);
    await page.getByRole('button', { name: 'Regel toevoegen' }).click();
    await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
    await page.getByLabel('Prijs regel 1').fill('100,00');
    await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
    await page.getByRole('button', { name: 'Definitief maken' }).click();
    await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
    await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 30_000 });
    const invoiceUrl = page.url();
    await expect(page.getByRole('button', { name: 'Via Peppol versturen' })).toHaveCount(0);

    // The provider: a wrong key is not saved, the right one is and never shows again.
    await page.goto('/instellingen');
    await page.getByRole('button', { name: 'Peppol' }).click();
    await expect(page.getByTestId('peppol-status')).toHaveText('Nog niet gekoppeld.', { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await page.getByLabel('API-sleutel').fill('een-verkeerde-sleutel');
    await page.getByLabel(/Facturen van leveranciers ontvangen/).check();
    await page.getByRole('button', { name: 'Verbinding testen en opslaan' }).click();
    await expect(page.getByTestId('form-error')).toContainText('weigert de API-sleutel', { timeout: 30_000 });
    await page.getByLabel('API-sleutel').fill(PEPPYRUS_KEY);
    await page.getByRole('button', { name: 'Verbinding testen en opslaan' }).click();
    await expect(page.getByTestId('peppol-status')).toHaveText('Gekoppeld met Peppyrus als 0208:0999999922. Ontvangen staat aan.', { timeout: 30_000 });
    expect(await page.content()).not.toContain(PEPPYRUS_KEY);
    await page.screenshot({ path: 'test-results/shots/peppol-instellingen.png', fullPage: true });

    // Sending, once.
    await page.goto(invoiceUrl);
    await page.getByRole('button', { name: 'Via Peppol versturen' }).click();
    await expect(page.getByTestId('peppol-recipient')).toHaveText('0208:0876543270', { timeout: 30_000 });
    expect(fake.state.messages).toEqual([]);
    await page.screenshot({ path: 'test-results/shots/peppol-versturen.png', fullPage: true });
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Versturen via Peppol' }).click();
    await expect(page.getByTestId('peppol-history-item')).toContainText('Onderweg', { timeout: 60_000 });
    expect(fake.state.messages).toHaveLength(1);
    await expect(page.getByRole('button', { name: 'Via Peppol versturen' })).toHaveCount(0);
    await page.goto(`${invoiceUrl}/peppol`);
    await expect(page.getByTestId('peppol-refused')).toContainText('al via Peppol verstuurd');
    fake.state.messages[0]!.folder = 'Sent';
    await page.goto(invoiceUrl);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Status vernieuwen' }).click();
    await expect(page.getByTestId('peppol-history-item')).toContainText('Afgeleverd', { timeout: 30_000 });
    await page.screenshot({ path: 'test-results/shots/peppol-verstuurd.png', fullPage: true });

    // Receiving: one invoice, and something that is no invoice.
    fake.deliver('<ApplicationResponse/>');
    fake.deliver(ublBytes({ id: 'L-2026-7' }));
    await page.goto('/inkoop');
    await page.getByRole('button', { name: 'Ontvangen via Peppol' }).click();
    await expect(page.getByTestId('peppol-received')).toContainText('Nog niets ontvangen.', { timeout: 30_000 });
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Nu ophalen' }).click();
    await expect(page.getByTestId('form-success')).toHaveText('2 nieuwe berichten opgehaald. 1 daarvan kon Daelder niet inlezen.', { timeout: 30_000 });
    await expect(page.getByTestId('peppol-received-item')).toHaveCount(2);
    await page.screenshot({ path: 'test-results/shots/peppol-ontvangen.png', fullPage: true });
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Origineel downloaden' }).last().click();
    expect((await download).suggestedFilename()).toMatch(/^peppol-.*\.xml$/);
    await page.getByRole('link', { name: 'Naar het inkoopstuk' }).click();
    await expect(page.getByLabel('Factuurnummer')).toHaveValue('L-2026-7', { timeout: 30_000 });
  } finally {
    await fake.close();
  }
});
