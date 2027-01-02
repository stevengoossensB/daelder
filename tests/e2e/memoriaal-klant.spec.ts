import { createEuCustomer } from './bookkeeping';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';
import { shot } from './mail/helpers';
import { expect, test } from './test';

// A memoriaal with a VAT code that asks for the VAT id of the customer: the form asks for the customer, and the ICP list
// shows them. Only invented data.

const YEAR = new Date().getFullYear() - 1;

test('a memoriaal for a service to another EU country names the customer, who is on the ICP list', async ({ page }) => {
  test.setTimeout(90_000);
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);
  await createEuCustomer(page);

  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-05-10`);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Dienst naar Duitsland');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '0510 - Privéstortingen' });
  await page.getByLabel('Debet regel 1').fill('125,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '8000 - Omzet' });
  await page.getByLabel('Credit regel 2').fill('125,00');
  const [code, customer] = [page.getByLabel('Btw-code regel 2'), page.getByLabel('Klant regel 2')];

  // Only such a code asks for a customer, in the place of the document.
  await code.selectOption({ label: 'V21 - Verkoop 21%' });
  await expect(customer).toHaveCount(0);
  await expect(page.getByLabel('Verwijzing regel 2')).toBeVisible();
  await code.selectOption({ label: 'VEUD - Verkoop diensten EU, btw verlegd' });
  await expect(page.getByLabel('Verwijzing regel 2')).toHaveCount(0);
  await expect(page.getByText('Klant verplicht bij deze btw-code')).toBeVisible();

  // Without one the draft is kept, and the refusal says which line.
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByTestId('form-error')).toContainText('Regel 2: Btw-code VEUD vraagt het btw-id van de klant. Kies bij deze regel de klant.');
  await shot(page, 'memoriaal-klant');
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, 'memoriaal-klant-telefoon');
  await page.setViewportSize({ width: 1280, height: 720 });

  // With another code the customer is gone again, so that it is never sent along unseen.
  const kunde = await customer.locator('option', { hasText: 'Kunde GmbH' }).getAttribute('value');
  await customer.selectOption(kunde);
  await code.selectOption({ label: 'V21 - Verkoop 21%' });
  await code.selectOption({ label: 'VEUD - Verkoop diensten EU, btw verlegd' });
  await expect(customer).toHaveValue('');
  await customer.selectOption(kunde);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(customer.locator('option:checked')).toContainText('Kunde GmbH');
  await expect(customer).toBeDisabled();

  await page.goto(`/rapporten/btw?jaar=${YEAR}&kwartaal=2`);
  await expect(page.getByRole('row', { name: /DE123456789/ })).toContainText('EUR 125,00');
});
