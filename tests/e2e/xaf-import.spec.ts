import path from 'node:path';
import { miniXaf } from '../helpers/mini-xaf';
import { expect, test } from './test';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// XAF import through the UI with the anonymised auditfile and the suggested mapping.

const FILE = path.resolve(import.meta.dirname, '../fixtures/xaf/auditfile-4.0.xaf');

test('import an auditfile with the suggested mapping', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  await page.goto('/instellingen/import');
  await expect(page.getByRole('heading', { name: 'Boekhouding importeren (XAF)' })).toBeVisible();
  await page.getByLabel('Auditfile (.xaf)').setInputFiles(FILE);

  const preview = page.getByTestId('import-preview');
  await expect(preview).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('preview-format')).toHaveText('XAF 4.0');
  await expect(page.getByTestId('preview-year')).toHaveText('2025');
  await expect(page.getByTestId('account-mapping').getByTestId('account-row').first()).toBeVisible();
  await expect(page.getByTestId('open-items-preview')).toBeVisible();
  await expect(page.getByTestId('import-warning')).toContainText('alleen-lezen');
  await expect(page.getByTestId('preview-blockers')).toHaveCount(0);
  await expect(page.getByTestId('preview-missing-opening')).toHaveCount(0);
  await expect(page.getByTestId('starts-at-zero')).toHaveCount(0);

  // The suggestions are preselected: the confirm button is enabled
  const confirm = page.getByTestId('import-confirm');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await page.getByRole('button', { name: 'Ja, importeren' }).click();

  await expect(page.getByTestId('import-result')).toContainText('Import voltooid: boekjaar 2025', { timeout: 60_000 });
  await expect(page.getByTestId('previous-imports').getByRole('row').filter({ hasText: '2025' })).toBeVisible();

  // Reports: the imported balance sheet balances
  await page.goto('/rapporten/balans?datum=2025-12-31');
  await expect(page.getByTestId('balance-status')).toHaveText('De balans is in evenwicht.');
  await expect(page.getByTestId('balance-warning')).toHaveCount(0);

  // The anonymised auditfile has four open purchase documents (no open debtors): listed as imported
  await page.goto('/inkoop');
  const imported = page.getByRole('row').filter({ hasText: 'Geïmporteerd' });
  await expect(imported).toHaveCount(4);
  await imported.first().getByRole('link').click();
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('purchase-status').getByTestId('imported-badge')).toBeVisible();
});

test('an auditfile without an opening balance asks for a confirmation first', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const upload = async (opening?: [string, number][]) => {
    const file = miniXaf({ year: 2025, opening, txs: [{ date: '2025-02-01', lines: [['4000', 12100], ['1600', -12100]] }] });
    await page.getByLabel('Auditfile (.xaf)').setInputFiles({ name: 'oud.xaf', mimeType: 'application/xml', buffer: Buffer.from(file) });
    await expect(page.getByTestId('import-preview')).toBeVisible({ timeout: 30_000 });
  };

  await page.goto('/instellingen/import');
  await page.waitForLoadState('networkidle');
  await upload();
  await expect(page.getByTestId('preview-missing-opening')).toContainText('In deze auditfile staat geen beginbalans.');
  await expect(page.getByTestId('preview-missing-opening')).toContainText('boekjaar 2025');
  const confirm = page.getByTestId('import-confirm');
  const tick = page.getByRole('checkbox', { name: 'Aan het begin van boekjaar 2025 stond er niets op de balans, of de beginbalans staat als gewone boeking in dit bestand.' });
  await expect(confirm).toBeDisabled();
  await tick.check();
  await expect(confirm).toBeEnabled();

  // Another file starts without the tick, and one with an opening balance does not ask.
  await page.getByRole('button', { name: 'Ander bestand kiezen' }).click();
  await upload([['1300', 2000], ['0500', -2000]]);
  await expect(page.getByTestId('preview-missing-opening')).toHaveCount(0);
  await expect(tick).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  await page.getByRole('button', { name: 'Ander bestand kiezen' }).click();
  await upload();
  await expect(tick).not.toBeChecked();
  await expect(confirm).toBeDisabled();

  await tick.check();
  await confirm.click();
  await page.getByRole('button', { name: 'Ja, importeren' }).click();
  await expect(page.getByTestId('import-result')).toContainText('Import voltooid: boekjaar 2025', { timeout: 60_000 });
  await expect(page.getByTestId('import-result')).toContainText('dan zijn alle saldi op de balans op nul begonnen');
});
