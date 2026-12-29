import { expect, test } from '@playwright/test';
import { FAKE_VIES_PORT } from '../../playwright.config';
import { startFakeVies } from '../helpers/fake-vies';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// A customer's VAT number in VIES: on the contact, and before an invoice without VAT is made final (BE75). The company is invented.

test('a VAT number is checked in VIES on the contact and before the invoice', async ({ page }) => {
  test.slow();
  const vies = await startFakeVies(FAKE_VIES_PORT);
  try {
    const shot = (name: string) => (process.env.SCREENSHOT_DIR ? page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/${name}.png`, fullPage: true }) : undefined);
    const { administration, registrationPath } = createUserWithAdministration();
    await addVirtualAuthenticator(page);
    await registerAndSignIn(page, registrationPath, administration);
    await page.goto('/contacten/nieuw');
    await page.getByLabel('Bedrijfsnaam').fill('Kunde');
    await page.getByLabel('Land', { exact: true }).fill('DE');
    await page.getByLabel('Btw-id').fill('DE123456789');
    await page.getByRole('button', { name: 'Contact aanmaken' }).click();
    await expect(page).toHaveURL(/\/contacten$/, { timeout: 30_000 });
    await page.getByRole('link', { name: 'Kunde' }).click();

    const box = page.getByTestId('vat-id-check');
    await expect(box).toContainText('nog niet nagekeken', { timeout: 30_000 });
    vies.state.problem = 'MS_UNAVAILABLE';
    await box.getByRole('button', { name: 'Nakijken in VIES' }).click();
    await expect(box.getByRole('alert')).toContainText('antwoordt nu niet in VIES', { timeout: 20_000 });
    await expect(box).toContainText('nog niet nagekeken');
    vies.state.problem = null;
    vies.state.numbers.set('DE123456789', { name: 'Kunde GmbH', address: 'Hauptstrasse 5\n10115 Berlin' });
    await box.getByRole('button', { name: 'Nakijken in VIES' }).click();
    await expect(box).toContainText('Geldig volgens VIES.', { timeout: 20_000 });
    await shot('vies-contact');
    await box.getByRole('button', { name: 'Naam en adres invullen' }).click();
    await expect(page.getByLabel('Bedrijfsnaam')).toHaveValue('Kunde GmbH');
    await expect(page.getByLabel('Plaats')).toHaveValue('Berlin');
    await page.getByRole('button', { name: 'Contact opslaan' }).click();
    await expect(page.getByTestId('form-success')).toHaveText('Contact opgeslagen.', { timeout: 20_000 });
    await page.getByLabel('Btw-id').fill('DE999999999');
    await expect(page.getByText('Sla het contact op om het btw-nummer na te kijken in VIES.')).toBeVisible();
    await page.getByRole('button', { name: 'Contact opslaan' }).click();
    await expect(box).toContainText('nog niet nagekeken', { timeout: 20_000 });

    await page.goto('/verkoop/nieuw');
    await page.getByLabel('Klant').selectOption({ label: 'Kunde GmbH' });
    await page.getByRole('button', { name: 'Concept maken' }).click();
    await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Regel toevoegen' }).click();
    await page.getByLabel('Omschrijving regel 1').fill('Advies');
    await page.getByLabel('Prijs regel 1').fill('50,00');
    await page.getByLabel('Btw-code regel 1').selectOption({ label: 'VEUD - Verkoop diensten EU, btw verlegd' });
    await page.getByRole('button', { name: 'Definitief maken' }).click();
    await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
    const question = page.getByTestId('confirm-vat-id');
    await expect(question).toContainText('Btw-nummer DE999999999 is volgens VIES niet geldig', { timeout: 30_000 });
    await shot('vies-factuur');
    // Going on is up to the user; what is missing on this invoice is said next.
    await question.getByRole('button', { name: 'Toch definitief maken' }).click();
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId('form-error')).toBeVisible({ timeout: 20_000 });
  } finally {
    await vies.close();
  }
});
