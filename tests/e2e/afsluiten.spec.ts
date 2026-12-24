import { expect, test } from '@playwright/test';
import { draftInvoice, bookInvoice, prepareInvoicing } from './bookkeeping';
import { ownerDb } from '../../src/db/admin';
import { reopenPeriod } from '../../src/services/reopen';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

const YEAR = new Date().getFullYear() - 1;

test('close a VAT quarter, get refused on a new invoice in it, and post a memoriaal entry', async ({ page }) => {
  // Many screens in one test: close to the default 30 s when the dev server still has to compile them.
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await prepareInvoicing(page);
  await bookInvoice(page, `${YEAR}-02-15`);

  // Close Q1 through the UI, with the confirmation
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Open');
  await expect(page.getByTestId('quarter-payable-1')).toHaveText('EUR 42,00');
  await page.getByTestId('close-quarter-1').click();
  await expect(page.getByTestId('close-quarter-confirm-1')).toContainText('Dit kan in de app niet ongedaan worden gemaakt');
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('close-quarter-1')).toHaveCount(0);
  // Filing date: set once, after the end of the quarter
  await page.getByTestId('set-filed-on-1').click();
  await page.getByLabel('Aangifte ingediend op').fill(`${YEAR}-03-15`);
  await page.getByRole('button', { name: 'Vastleggen' }).click();
  await expect(page.getByTestId('filed-on-form-1').getByTestId('form-error')).toContainText(/kwartaal/i);
  await page.getByLabel('Aangifte ingediend op').fill(`${YEAR}-04-15`);
  await page.getByRole('button', { name: 'Vastleggen' }).click();
  await expect(page.getByTestId('quarter-1')).toContainText(`aangifte gedaan op 15-04-${YEAR}`, { timeout: 20_000 });
  await expect(page.getByTestId('set-filed-on-1')).toHaveCount(0);
  // The next quarter is open and may be closed now (it has ended, nothing is blocking it)
  await expect(page.getByTestId('quarter-status-2')).toHaveText('Open');

  // A new invoice with VAT in the closed quarter is refused, in Dutch
  await draftInvoice(page, `${YEAR}-03-10`);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('form-error')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('form-error')).toContainText(/afgesloten|btw/i);

  // Memoriaal: create a draft, post it, see it in the list and in the journal
  const today = new Date().toISOString().slice(0, 10);
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Datum', { exact: true }).fill(today);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Correctie privestorting');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '0500 - Eigen vermogen' });
  await page.getByLabel('Debet regel 1').fill('50,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '0510 - Privéstortingen' });
  await page.getByLabel('Credit regel 2').fill('50,00');
  await expect(page.getByTestId('total-debit')).toHaveText('EUR 50,00');
  await expect(page.getByTestId('total-credit')).toHaveText('EUR 50,00');
  await expect(page.getByTestId('total-difference')).toHaveText('EUR 0,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByTestId('entry-posted')).toBeVisible();
  const entryUrl = page.url();

  // A second tab opened before the reversal, to try a second reversal later
  const stale = await page.context().newPage();
  await stale.goto(entryUrl);
  await expect(stale.getByRole('button', { name: 'Tegenboeken' })).toBeVisible();

  // Reverse into an open period (today); a date in the closed quarter is refused first
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await page.getByLabel('Datum tegenboeking').fill(`${YEAR}-02-20`);
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('form-error')).toBeVisible({ timeout: 20_000 });
  await page.getByLabel('Datum tegenboeking').fill(today);
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('entry-reversed')).toContainText('Tegengeboekt op', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Tegenboeken' })).toHaveCount(0);

  // The second attempt on the stale page shows the service's Dutch error
  await stale.getByRole('button', { name: 'Tegenboeken' }).click();
  await stale.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(stale.getByTestId('form-error')).toBeVisible({ timeout: 20_000 });
  await stale.close();

  await page.goto('/memoriaal');
  const row = page.getByTestId('manual-entry-list').getByRole('row').filter({ hasText: 'Correctie privestorting' });
  await expect(row).toContainText('Definitief');
  await page.goto('/rapporten/journaal?q=Correctie');
  await expect(page.getByTestId('journal-entry-item')).toHaveCount(2);
  await expect(page.getByTestId('journal-entry-item').first()).toContainText('Tegenboeking');
});

test('a memoriaal line without an account is refused, not left out', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Omschrijving', { exact: true }).fill('Privé opzij gezet');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '0500 - Eigen vermogen' });
  await page.getByLabel('Debet regel 1').fill('100,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '0510 - Privéstortingen' });
  await page.getByLabel('Credit regel 2').fill('100,00');
  // Two lines that cancel out, so the totals agree with and without them
  for (const [n, side] of [[3, 'Debet'], [4, 'Credit']] as const) {
    await page.getByRole('button', { name: 'Regel toevoegen' }).click();
    await page.getByLabel(`${side} regel ${n}`).fill('50,00');
  }
  await expect(page.getByTestId('total-difference')).toHaveText('EUR 0,00');
  for (const name of ['Definitief maken', 'Concept opslaan']) {
    await page.getByRole('button', { name }).click();
    await expect(page.getByTestId('form-error')).toContainText('Regel 3: kies een rekening');
    await expect(page).toHaveURL(/\/memoriaal\/nieuw$/);
  }

  // A line that is still completely empty is left out
  await page.getByLabel('Debet regel 3').fill('');
  await page.getByLabel('Credit regel 4').fill('');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('entry-line')).toHaveCount(2);
});

test('a quarter reopened with the script is open again on the screen, with who, when and why, and closes again', async ({ page }) => {
  const { administration, email, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  const close = async () => {
    await page.getByTestId('close-quarter-1').click();
    await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
    await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  };
  await close();
  await expect(page.getByTestId('reopenings')).toHaveCount(0);

  const [adm] = await ownerQuery<{ id: string }>('select id from administrations where name = $1', [administration]);
  const { db, close: closeDb } = ownerDb(process.env.DATABASE_OWNER_URL!);
  try {
    await reopenPeriod(db, { administrationId: adm!.id, email, reason: 'Bon vergeten', target: { kind: 'quarter', year: YEAR, quarter: 1 }, notFiled: true }, { confirm: true });
  } finally {
    await closeDb();
  }
  await page.reload();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Open');
  await expect(page.getByTestId('quarter-1').getByTestId('reopenings')).toContainText(/Heropend op \d\d-\d\d-\d{4} door E2E .*Reden: Bon vergeten/);
  await close();
  await expect(page.getByTestId('quarter-1').getByTestId('reopenings')).toContainText('Bon vergeten');
});

test('a new memoriaal with a VAT correction above EUR 1.000 keeps its warning on its own page', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Omschrijving', { exact: true }).fill('Omzet vergeten');
  await page.getByLabel('Rekening regel 1').selectOption({ label: '0510 - Privéstortingen' });
  await page.getByLabel('Debet regel 1').fill('1050,00');
  await page.getByLabel('Rekening regel 2').selectOption({ label: '1500 - Te betalen btw' });
  await page.getByLabel('Btw-code regel 2').selectOption({ label: 'V21 - Verkoop 21%' });
  await page.getByLabel('Credit regel 2').fill('1050,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByTestId('entry-posted')).toBeVisible();
  await expect(page.getByTestId('entry-warnings')).toContainText('Btw-afdracht');
  await page.reload();
  await expect(page.getByTestId('entry-warnings')).toContainText('Btw-afdracht');
  // Reversed on the same day: no effect left, so no warning either
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('entry-reversed')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('entry-warnings')).toHaveCount(0);
});
