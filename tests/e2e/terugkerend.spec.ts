import { expect, test } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// An invoice that comes back: made from a draft, prepared on its date, seen on the dashboard, paused and stopped (BE74).

test('a recurring invoice is prepared as a draft', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Klant BV');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 30_000 });
  await page.goto('/verkoop/nieuw');
  await page.getByLabel('Klant').selectOption({ label: 'Klant BV' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await page.getByLabel('Omschrijving regel 1').fill('Hosting');
  await page.getByLabel('Prijs regel 1').fill('50,00');
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await page.reload();

  await page.getByRole('link', { name: 'Deze factuur laten terugkeren' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Factuur laten terugkeren', { timeout: 60_000 });
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam' }).format(new Date());
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Omschrijving regel 1').fill('Hosting {maand}');
  await page.getByLabel('Volgende datum').fill('2020-01-01');
  await page.getByRole('button', { name: 'Bewaren' }).click();
  await expect(page.getByTestId('recurring-form').getByRole('alert')).toContainText('verleden', { timeout: 20_000 });
  await expect(page.getByLabel('Omschrijving regel 1')).toHaveValue('Hosting {maand}');
  await page.getByLabel('Volgende datum').fill(today);
  await page.getByRole('button', { name: 'Bewaren' }).click();

  // The first one is there at once.
  await expect(page).toHaveURL(/\/verkoop\/terugkerend\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByTestId('recurring-periods').getByRole('link', { name: 'Concept' })).toHaveCount(1);
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/terugkerend.png`, fullPage: true });

  await page.goto('/');
  await expect(page.getByTestId('recurring')).toContainText('1 terugkerende factuur staat klaar als concept');
  if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/terugkerend-dashboard.png` });
  await page.getByTestId('recurring').getByRole('link', { name: /Klant BV/ }).click();
  await expect(page.getByLabel('Omschrijving regel 1')).toHaveValue('Hosting {maand}', { timeout: 30_000 });

  await page.goto('/verkoop/terugkerend');
  await page.getByTestId('recurring-list').getByRole('link', { name: 'Klant BV' }).click();
  await page.getByRole('button', { name: 'Pauzeren' }).click();
  await expect(page.getByRole('button', { name: 'Hervatten' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Stoppen' }).click();
  await expect(page.getByText('Elke maand. Gestopt.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('recurring-form')).toHaveCount(0);
});
