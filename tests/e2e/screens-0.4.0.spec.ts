import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { E2E_BACKUP_DIR } from '../../playwright.config';
import { ingCsv } from '../helpers/bank';
import { prepareInvoicing } from './bookkeeping';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// Screens of 0.4.0: the question before a receipt counts twice (issue 17), undoing a private payment
// (issue 20) and the last backup at Instellingen (issue 18). All data is invented.

const YEAR = new Date().getFullYear();

async function signUp(page: Page): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  return administration;
}

for (const withVat of [true, false]) {
  test(`a receipt already booked as revenue is asked about before an invoice becomes final (${withVat ? 'with' : 'without'} VAT returns)`, async ({ page }) => {
    test.setTimeout(90_000);
    const administration = await signUp(page);
    await prepareInvoicing(page);
    if (!withVat) await ownerQuery(`update administrations set vat_period = 'none' where name = $1`, [administration]);

    await page.goto('/bank');
    const csv = ingCsv('NL61TEST0009999999', [{ date: `${YEAR}-07-01`, amountCents: withVat ? 24200 : 20000, name: 'Klant BV', iban: 'NL91TEST0000000099', description: 'Betaling advieswerk' }]);
    await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
    await page.goto('/bank/verwerken');
    await expect(page.getByTestId('tx-detail').getByTestId('no-suggestions')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('d');
    await expect(page.getByRole('combobox', { name: 'Grootboekrekening' })).toBeFocused();
    await page.keyboard.type('8000');
    await page.keyboard.press('Enter');
    if (withVat) {
      await expect(page.getByRole('combobox', { name: 'Btw-code' })).toBeFocused();
      await page.keyboard.type('V21');
      await page.keyboard.press('Enter');
    }
    await expect(page.getByTestId('tx-empty')).toBeVisible({ timeout: 20_000 });

    await page.goto('/verkoop/nieuw');
    await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
    await page.getByLabel('Factuurdatum').fill(`${YEAR}-06-15`);
    await page.getByRole('button', { name: 'Concept maken' }).click();
    await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
    const id = page.url().split('/').pop()!;
    await page.getByRole('button', { name: 'Regel toevoegen' }).click();
    await page.getByLabel('Omschrijving regel 1').fill('Advieswerk');
    await page.getByLabel('Aantal regel 1').fill('2');
    await page.getByLabel('Prijs regel 1').fill('100,00');
    if (withVat) await page.getByLabel('Btw-code regel 1').selectOption({ label: 'V21 - Verkoop 21%' });
    await page.getByLabel('Omzetrekening regel 1').selectOption({ label: '8000 - Omzet' });

    const question = page.getByTestId('confirm-direct-receipt');
    const ask = async () => {
      await page.getByRole('button', { name: 'Definitief maken', exact: true }).click();
      await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
      await expect(question).toContainText('rechtstreeks als omzet geboekt', { timeout: 20_000 });
    };
    await ask();
    await expect(question).toContainText('Er is niets definitief gemaakt');
    await expect(question.getByRole('link', { name: 'Naar de banktransacties' })).toHaveAttribute('href', '/bank/verwerken');
    await expect(question).toContainText('tabblad Verwerkt');
    if (!withVat) await expect(question).not.toContainText(/btw/i);
    // It is a question, not a newer version of the draft.
    await expect(page.getByRole('button', { name: 'Nieuwste versie laden' })).toHaveCount(0);
    expect((await ownerQuery<{ status: string }>('select status from sales_invoices where id = $1', [id]))[0]!.status).toBe('draft');

    await question.getByRole('button', { name: 'Annuleren' }).click();
    await expect(question).toHaveCount(0);
    await ask();
    await question.getByRole('button', { name: 'Toch definitief maken' }).click();
    await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
  });
}

test('a private payment can be taken back', async ({ page }) => {
  await signUp(page);
  await page.goto('/inkoop');
  const pdf = Buffer.from(`%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 121,00', { timeout: 20_000 });

  const undo = page.getByRole('button', { name: 'Privé betaald terugdraaien' });
  await expect(undo).toHaveCount(0);
  await page.getByRole('button', { name: 'Privé betaald', exact: true }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('Betaald');

  await undo.click();
  const form = page.getByTestId('reverse-private-form');
  // Before the payment itself is refused, with the message of the service.
  await form.getByLabel('Datum tegenboeking').fill('2026-01-01');
  await form.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(page.getByTestId('form-error')).toContainText('niet eerder gedateerd');
  await form.getByLabel('Datum tegenboeking').fill(new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' }));
  await form.getByRole('button', { name: 'Tegenboeking bevestigen' }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 121,00');
  await expect(form).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Privé betaald', exact: true })).toBeVisible();
});

test('Instellingen tells when the last backup was made', async ({ page }) => {
  await rm(E2E_BACKUP_DIR, { recursive: true, force: true });
  await signUp(page);
  await page.goto('/instellingen');
  const line = page.getByTestId('last-backup');
  await expect(line).toHaveText('Laatste backup: er staat nog geen backup in de backupmap.');

  const newest = path.join(E2E_BACKUP_DIR, 'daelder-2026-03-01T12-30-00Z');
  await mkdir(newest, { recursive: true });
  await writeFile(path.join(newest, 'manifest.json'), JSON.stringify({ missing: [] }));
  await page.reload();
  // Dutch time: an hour later than UTC in winter.
  await expect(line).toHaveText('Laatste backup: 1 maart 2026 om 13:30');
  await rm(E2E_BACKUP_DIR, { recursive: true, force: true });
});
