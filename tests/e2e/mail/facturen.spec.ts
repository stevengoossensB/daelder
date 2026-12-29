import { type Page, expect, test } from '@playwright/test';
import { expectNoSidewaysScroll, fillInvitation, invitedPerson, joinWithNewPasskey, newOwner, newPerson } from '../access';
import { bookInvoice, prepareInvoicing } from '../bookkeeping';
import { address, mails, ownerQuery, pathIn, shot, waitMail } from './helpers';

// PLAN.md fase 22: from the invoice to the mail for the customer, with the own text of the company.

const YEAR = new Date().getFullYear();
const open = (page: Page, name: string) => page.getByRole('main').getByRole('button', { name, exact: true }).or(page.getByRole('main').getByRole('link', { name, exact: true })).click();

test('an invoice is mailed after a look at it, and what was sent stays with the invoice', async ({ page }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await prepareInvoicing(page);
  const id = await bookInvoice(page, `${YEAR}-06-15`);
  const customer = address('klant');

  // First the address for the answers.
  await open(page, 'Mailen');
  await expect(page.getByTestId('no-reply-address')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('mail-form')).toHaveCount(0);
  await shot(page, 'mailen-zonder-antwoordadres');
  await page.getByRole('link', { name: 'Vul het in bij Instellingen' }).click();
  await page.getByLabel('E-mailadres', { exact: true }).fill('info@mijnbedrijf.example');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success').first()).toBeVisible();

  // An own text; a field that does not exist is refused.
  await open(page, 'Mailteksten');
  const text = page.getByTestId('text-invoice-nl');
  await expect(text).toBeVisible({ timeout: 30_000 });
  await shot(page, 'mailteksten');
  await text.getByLabel('Tekst').fill('Dag {klant},\n\nHierbij {factuurnummer} van {bedrag}.');
  await text.getByRole('button', { name: 'Tekst opslaan' }).click();
  await expect(text.getByTestId('form-error')).toContainText('{bedrag}');
  await text.getByLabel('Tekst').fill('Dag {klant},\n\nHierbij {factuurnummer} van {totaal}, graag op {iban}.');
  await text.getByRole('button', { name: 'Tekst opslaan' }).click();
  await expect(text.getByTestId('form-success')).toHaveText('Tekst opgeslagen.');
  await expect(text.getByRole('button', { name: 'Standaardtekst terugzetten' })).toBeVisible();

  // One language at a time, and no choice while there is only Dutch (B215).
  const choice = page.getByRole('navigation', { name: 'Taal van de mailteksten' });
  await expect(choice).toHaveCount(0);
  await ownerQuery("update administrations set invoice_languages = '{de,fr}' where name = $1", [administration]);
  await page.reload();
  await expect(page.getByTestId(/^text-/)).toHaveCount(2);
  await choice.getByText('Duits').click();
  await expect(page.getByTestId('text-invoice-de').getByLabel('Onderwerp')).toHaveValue('Rechnung {factuurnummer} von {bedrijfsnaam}');
  await expect(page.getByTestId(/^text-/)).toHaveCount(2);
  await expect(page.getByTestId('placeholders')).toContainText('Januar 2026');
  await shot(page, 'mailteksten-duits');

  // The company has no IBAN, so that field is still open.
  await page.goto(`/verkoop/${id}/mailen`);
  await page.waitForLoadState('networkidle');
  const form = page.getByTestId('mail-form');
  await expect(form.getByTestId('mail-from')).toContainText(administration);
  await expect(form.getByTestId('mail-reply-to')).toHaveText('info@mijnbedrijf.example');
  await expect(form.getByLabel('Tekst')).toHaveValue(`Dag Klant BV,\n\nHierbij ${YEAR}-0001 van EUR 242,00, graag op {iban}.`);
  await expect(form.getByTestId('placeholders-left')).toContainText('{iban}');
  await expect(form.getByRole('button', { name: 'Versturen' })).toBeDisabled();
  await shot(page, 'mailen');
  await form.getByLabel('Tekst').fill('Bij deze.');
  await form.getByLabel('Aan', { exact: true }).fill(customer);
  await expect(form.getByLabel('E-mailadres bij de klant bewaren')).toBeChecked();
  await form.getByRole('button', { name: 'Versturen' }).dblclick();
  await expect(page).toHaveURL(new RegExp(`/verkoop/${id}$`), { timeout: 30_000 });
  const item = page.getByTestId('mail-history-item');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(customer);
  await expect(item).toContainText('Verstuurd');
  await item.locator('summary').click();
  await expect(item).toContainText('Bij deze.');
  await shot(page, 'factuur-gemaild');

  const mail = await waitMail(customer, /Factuur/);
  expect(mail).toMatchObject({ text: 'Bij deze.', replyTo: 'info@mijnbedrijf.example', attachment: { filename: `factuur-${YEAR}-0001.pdf` } });
  expect(await mails(customer, /./)).toHaveLength(1);

  // The address was kept, and a second time the screen says what went before.
  await open(page, 'Mailen');
  await expect(form.getByLabel('Aan', { exact: true })).toHaveValue(customer);
  await expect(page.getByTestId('mail-notes')).toContainText(`naar ${customer}`);
  await expect(form.getByLabel('E-mailadres bij de klant bewaren')).toHaveCount(0);
  await page.setViewportSize({ width: 375, height: 800 });
  await expectNoSidewaysScroll(page);
  await shot(page, 'mailen-telefoon');
  await open(page, 'Annuleren');
  await expect(item).toHaveCount(1);
  await expectNoSidewaysScroll(page);
  await shot(page, 'factuur-gemaild-telefoon');
});

test('who may only look sees what was mailed, without a way to mail', async ({ page, browser }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await prepareInvoicing(page);
  const id = await bookInvoice(page, `${YEAR}-06-15`);
  await page.goto('/instellingen');
  await page.getByLabel('E-mailadres', { exact: true }).fill('info@mijnbedrijf.example');
  await page.getByRole('button', { name: 'Bedrijfsgegevens opslaan' }).click();
  await expect(page.getByTestId('form-success').first()).toBeVisible();
  await page.goto(`/verkoop/${id}/mailen`);
  await page.waitForLoadState('networkidle');
  const customer = address('klant');
  await page.getByLabel('Aan', { exact: true }).fill(customer);
  await page.getByLabel('Tekst').fill('Bij deze.');
  await page.getByRole('button', { name: 'Versturen' }).click();
  await expect(page.getByTestId('mail-history-item')).toContainText(customer, { timeout: 30_000 });

  const person = invitedPerson('Bo');
  await page.goto('/instellingen/personen');
  await fillInvitation(page, person, 'Alleen lezen');
  await page.getByTestId('confirm-invite').getByRole('button', { name: 'Ja, versturen' }).click();
  const guest = await newPerson(browser);
  await joinWithNewPasskey(guest, pathIn(await waitMail(person.email, /Uitnodiging voor/)), administration);
  await guest.goto(`/verkoop/${id}`);
  await expect(guest.getByTestId('mail-history-item')).toContainText(customer, { timeout: 30_000 });
  await expect(guest.getByText('Mailen', { exact: true })).toHaveCount(0);
  await guest.goto(`/verkoop/${id}/mailen`);
  await expect(guest.getByTestId('mail-form')).toHaveCount(0);
  await guest.context().close();
});
