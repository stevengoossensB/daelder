import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { E2E_EXPERTM_DIR } from '../../playwright.config';
import pg from 'pg';
import { exampleDossier } from '../helpers/expertm';
import { addVirtualAuthenticator, createUserWithAdministration } from './helpers';

// BE57: past years from Expert/M through the screen. The test plays the converter: it answers with an invented dossier.

async function newBelgianCompany(page: Page): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Land van je boekhouding').selectOption({ label: 'België' });
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Ondernemingsnummer').fill('0123456749');
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
  return administration;
}

/** The import as it was before BE62: without the invoices that were paid. */
async function forgetListed(administration: string): Promise<void> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await c.connect();
  try {
    await c.query('begin');
    for (const t of ['sales_invoices', 'purchase_documents']) {
      await c.query(`alter table ${t} disable trigger user`);
      await c.query(`delete from ${t} where ledger_import_id is not null and import_treatment is not null and administration_id in (select id from administrations where name = $1)`, [administration]);
      await c.query(`alter table ${t} enable trigger user`);
    }
    await c.query('commit');
  } finally {
    await c.end();
  }
}

/** Answers the first backup that arrives, as docker/expertm/run.sh does. */
async function convertOne(answer: string): Promise<void> {
  await expect.poll(async () => (await readdir(E2E_EXPERTM_DIR)).filter((f) => f.endsWith('.bak')).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const bak = path.join(E2E_EXPERTM_DIR, (await readdir(E2E_EXPERTM_DIR)).find((f) => f.endsWith('.bak'))!);
  const out = bak.replace(/bak$/, 'ndjson');
  await writeFile(`${out}.part`, answer);
  await rename(`${out}.part`, out);
  await rm(bak);
}

test('import past years from a backup of Expert/M', async ({ page }) => {
  test.slow();
  const administration = await newBelgianCompany(page);
  await page.goto('/instellingen');
  await page.getByRole('button', { name: 'Boekhouding importeren' }).click();
  await expect(page.getByRole('heading', { name: 'Boekjaren importeren uit Expert/M' })).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('converter-status')).toContainText('Zet eerst de omzetter aan');

  await mkdir(E2E_EXPERTM_DIR, { recursive: true });
  await writeFile(path.join(E2E_EXPERTM_DIR, 'ready'), '');
  await page.getByRole('button', { name: 'Opnieuw kijken' }).click();
  await expect(page.getByTestId('converter-status')).toContainText('De omzetter voor Expert/M draait');

  const converting = convertOne(exampleDossier().text());
  // Larger than a server action may be.
  await page.getByLabel('Back-up van Expert/M').setInputFiles({ name: 'Exp_test.bak', mimeType: 'application/octet-stream', buffer: Buffer.concat([Buffer.from('TAPE'), Buffer.alloc(25 * 1024 * 1024)]) });
  await converting;
  await expect(page.getByTestId('expertm-preview')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chosen-year')).toHaveCount(2);
  await expect(page.getByTestId('other-year')).toContainText('2025 (niet gekozen)');
  await expect(page.getByTestId('expertm-open-items')).toContainText('KH-91');
  await expect(page.getByTestId('expertm-blockers')).toHaveCount(0);

  // Another first year, and back.
  await page.getByLabel('Eerste boekjaar').selectOption({ label: '2024' });
  await expect(page.getByTestId('chosen-year')).toHaveCount(1);
  await page.getByLabel('Eerste boekjaar').selectOption({ label: '2022-2023' });
  await expect(page.getByTestId('chosen-year')).toHaveCount(2);

  const line = (a: string, d: string, c: string) => `<Rekening><RekeningNummer>${a}</RekeningNummer><BedragDebet>${d}</BedragDebet><BedragCredit>${c}</BedragCredit></Rekening>`;
  const balance = [['100000', '0', '10000,00'], ['140000', '0', '2700,00'], ['400000', '2509,00', '0'], ['411000', '147,00', '0'], ['440000', '0', '484,00'], ['451000', '0', '714,00'], ['550000', '11242,00', '0'], ['612000', '400,00', '0'], ['693000', '1500,00', '0'], ['700000', '0', '1900,00']];
  await page.getByLabel('Proefbalans (BAL<jaar>.xml)').setInputFiles({ name: 'BAL2024.xml', mimeType: 'text/xml', buffer: Buffer.from(`<TussentijdseStaat><Rekeningen>${balance.map((b) => line(b[0]!, b[1]!, b[2]!)).join('')}</Rekeningen></TussentijdseStaat>`) });
  await expect(page.getByTestId('balance-check')).toContainText('alle 10 rekeningen zijn tot op de cent gelijk');

  await page.getByRole('button', { name: 'Rekeningen nakijken' }).click();
  await expect(page.getByLabel('Rekening 400000 in Daelder', { exact: true }).locator('option:checked')).toContainText('400000');
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/preview.png`, fullPage: true });

  await page.getByTestId('expertm-confirm').click();
  await page.getByRole('button', { name: 'Ja, importeren' }).click();
  await expect(page.getByTestId('expertm-result')).toContainText('10 boekingen', { timeout: 60_000 });
  await expect(page.getByTestId('imported-years')).toContainText('2022-2023');
  await expect(page.getByTestId('vat-history')).toContainText('Kwartaal 1 2024');
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/result.png`, fullPage: true });

  await page.goto('/rapporten/balans?datum=2024-12-31');
  await expect(page.getByTestId('balance-status')).toHaveText('De balans is in evenwicht.');
  await page.goto('/instellingen/import');
  await expect(page.getByLabel('Back-up van Expert/M')).toHaveCount(0);
  await expect(page.getByTestId('paid-invoices')).toHaveCount(0);

  // BE62: the paid invoices of an import from before they came along.
  await forgetListed(administration);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('paid-invoices')).toContainText('1 inkoopfactuur en 2 verkoopfacturen');
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/button.png`, fullPage: true });
  await page.getByRole('button', { name: 'Facturen toevoegen' }).click();
  await expect(page.getByTestId('paid-invoices')).toContainText('toegevoegd aan Inkoop en Verkoop');
  for (const [list, numbers] of [['inkoop', ['KH-77', '15-01-2024']], ['verkoop', ['2023-01', '2023002', '2024001', '2024002']]] as const) {
    await page.goto(`/${list}`);
    for (const n of numbers) await expect(page.getByRole('main')).toContainText(n);
    if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${list}.png`, fullPage: true });
    const paid = list === 'inkoop' ? 'KH-77' : '2023002';
    await page.getByRole('row').filter({ hasText: paid }).getByRole('link').first().click();
    await expect(page).toHaveURL(new RegExp(`/${list}/[0-9a-f-]{36}`));
    await expect(page.getByRole('main')).toContainText('Geïmporteerd uit Expert/M');
    if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: `${process.env.E2E_SCREENSHOTS}/${list}-detail.png`, fullPage: true });
  }
});

test('a file that is no backup is refused in words', async ({ page }) => {
  test.slow();
  await newBelgianCompany(page);
  await page.goto('/instellingen/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Back-up van Expert/M').setInputFiles({ name: 'BAL2024.xml', mimeType: 'text/xml', buffer: Buffer.from('<TussentijdseStaat/>') });
  await expect(page.getByTestId('form-error')).toContainText('Dit is geen omgezette back-up van Expert/M', { timeout: 20_000 });
});
