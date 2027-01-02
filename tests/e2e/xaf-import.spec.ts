import path from 'node:path';
import { insertEarly } from '../helpers/early-entry';
import { miniXaf } from '../helpers/mini-xaf';
import { expect, test } from './test';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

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

test('the page Periodes after an import from 15 February up to and including 30 November', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  await page.goto('/instellingen/import');
  await page.waitForLoadState('networkidle');
  const file = miniXaf({ startDate: '2025-02-15', endDate: '2025-11-30', opening: [['1300', 2000], ['0500', -2000]], vat: true, txs: [{ date: '2025-10-10', lines: [['1300', 12100], ['8000', -10000, undefined, 'BTW1'], ['1500', -2100]] }, { date: '2025-10-11', lines: [['1300', 30000], ['8000', -30000, undefined, 'BTW2']] }] });
  await page.getByLabel('Auditfile (.xaf)').setInputFiles({ name: 'deel.xaf', mimeType: 'application/xml', buffer: Buffer.from(file) });
  await expect(page.getByTestId('import-preview')).toContainText('stel je daarom samen uit twee pakketten', { timeout: 30_000 });
  await page.getByTestId('import-confirm').click();
  await page.getByRole('button', { name: 'Ja, importeren' }).click();
  await expect(page.getByTestId('import-result')).toContainText('Import voltooid: boekjaar 2025', { timeout: 60_000 });

  // A purchase with EUR 210.00 input VAT from before the import, as an administration can have from before the database refused it.
  const [owner] = await ownerQuery<{ administrationId: string; userId: string }>('select m.administration_id as "administrationId", m.user_id as "userId" from memberships m join administrations a on a.id = m.administration_id where a.name = $1', [administration]);
  await insertEarly(owner!, { date: '2025-01-10', lines: [['4900', 100000], ['1400', 21000, 'input'], ['0520', -121000]] });

  await page.goto('/rapporten/periodes?jaar=2025');
  await expect(page.getByTestId('own-vat-1')).toContainText('In dit kwartaal staat 1 boeking van jezelf met btw, per saldo EUR 210,00 terug.');
  await expect(page.getByTestId('own-vat-2')).toHaveCount(0);
  await expect(page.getByTestId('year-warnings').getByRole('listitem')).toHaveText([/^Een deel van dit boekjaar komt uit de auditfile\. Na het afsluiten kan dit boekjaar niet meer worden heropend\.$/, /^Kwartaal 1: In dit kwartaal staat 1 boeking/]);
  const imported = page.getByTestId('quarter-3');
  await expect(page.getByTestId('quarter-status-3')).toHaveText('Geïmporteerd');
  await expect(imported).toContainText('Dit kwartaal komt uit de auditfile.');
  await expect(imported).not.toContainText('Uiterste aangiftedatum');
  await expect(page.getByTestId('blockers-3')).toHaveCount(0);
  await expect(page.getByTestId('close-quarter-3')).toHaveCount(0);

  await expect(page.getByTestId('quarter-status-4')).toHaveText('Open');
  await expect(page.getByTestId('outside-return-4')).toContainText('De cijfers tot en met 30-11-2025 zitten niet in deze aangifte');
  await expect(page.getByTestId('year-status')).toContainText('Het jaar sluit pas als kwartaal 4 is afgesloten.');
  await page.getByTestId('close-quarter-4').click();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-4')).toHaveText('Btw afgesloten');
  await expect(page.getByTestId('outside-return-4')).toBeVisible();
  await expect(page.getByTestId('year-quarters-to-close')).toHaveCount(0);
  await expect(page.getByTestId('quarter-payable-4')).toHaveText('EUR 0,00');

  // The VAT report has the imported part apart: the return of the quarter has none of it.
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await page.getByTestId('year-status').getByRole('button', { name: /afsluiten/ }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Na het afsluiten kan dit boekjaar niet meer worden heropend.');
  await page.getByRole('button', { name: 'Annuleren' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/rapporten/btw?jaar=2025&kwartaal=4');
  await expect(page.getByTestId('vat-notices')).toContainText('Op de ICP-lijst staan ook de regels uit de auditfile.');
  await expect(page.getByTestId('rubric-row-1a')).toContainText('EUR 21,00');
  await expect(page.getByTestId('rubric-imported-1a').getByRole('cell')).toHaveText(['', 'Waarvan uit de auditfile', 'EUR 100,00', 'EUR 21,00']);
  await expect(page.getByTestId('rubric-imported-5b')).toHaveCount(0);
  await expect(page.getByTestId('vat-imported')).toContainText('Van dit totaal komt EUR 21,00 te betalen uit de auditfile. Wat uit de auditfile komt, zit niet in een aangifte die je in Daelder maakt.');
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await page.goto('/rapporten/btw?jaar=2026&kwartaal=1');
  await expect(page.getByTestId('vat-imported')).toHaveCount(0);
  await page.goto('/rapporten/periodes?jaar=2024');
  await expect(page.getByTestId('quarter-status-4')).toHaveText('Voor de start');
});
