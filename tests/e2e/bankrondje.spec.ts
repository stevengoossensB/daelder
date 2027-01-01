import { readFileSync } from 'node:fs';
import { type Page, expect, test } from './test';
import { longDate } from '../../src/core/bank-guides';
import { addDays } from '../../src/core/sales-invoice';
import { today } from '../../src/core/today';
import { createZip } from '../../src/lib/zip';
import { type CamtStatement, type CamtTx, camtBytes, dailyFiles } from '../helpers/camt';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// "Bank bijwerken": from no account to balances that connect, a missing period, the confirmation and the reminder.
// Invented data only, with dates relative to today.

const IBAN = 'NL00RABO0999999901';
/** `n` days ago in the Netherlands. */
const ago = (n: number) => addDays(today(), -n);
const tx = (days: number, amountCents: number): CamtTx => ({ date: ago(days), amountCents, name: 'Verzonnen BV', description: `Betaling ${days}` });
const camtFile = (s: CamtStatement) => ({ name: `afschrift-${s.from}.xml`, mimeType: 'application/xml', buffer: Buffer.from(camtBytes(s)) });

async function signUp(page: Page): Promise<void> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
}

async function upload(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.goto('/bank/bijwerken');
  await page.getByTestId('import-input').setInputFiles(files);
  await expect(page.getByTestId('round-account')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('import-area')).not.toContainText('Bezig met importeren', { timeout: 30_000 });
}

async function expectNoSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test('from no account, with a bank choice and a zip with a file per day, to a balance that connects', async ({ page }) => {
  await signUp(page);
  await page.goto('/bank');
  await page.getByRole('button', { name: 'Bank bijwerken' }).click();
  await expect(page.getByRole('heading', { name: 'Bank bijwerken' })).toBeVisible();
  const banks = page.getByRole('group', { name: 'Welke bank heb je?' });
  await expect(page.getByTestId('bank-guide')).toHaveCount(0);
  // The radio itself is only there for screen readers and keys; the tile is what one clicks.
  await banks.getByText('ABN AMRO').click();
  await expect(banks.getByRole('radio', { name: 'ABN AMRO' })).toBeFocused();
  await expect(page.getByTestId('bank-guide')).toContainText('Bij- en afschrijvingen downloaden');
  await expect(page.getByTestId('bank-guide').getByRole('link', { name: 'Uitleg van ABN AMRO' })).toHaveAttribute('target', '_blank');
  // A radio group: the arrows move to the next bank, ASN Bank, and on to bunq.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(banks.getByRole('radio', { name: 'bunq' })).toBeChecked();
  await expect(page.getByTestId('bank-guide')).toContainText('Kies CSV als formaat');

  const zip = createZip(dailyFiles(IBAN, 100_000, [tx(4, 25_000), tx(3, -5_000), tx(2, 1_000), tx(1, -100)]));
  await upload(page, [{ name: 'transacties.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) }]);
  await expect(page.getByTestId('count-new')).toHaveText('4');
  await expect(page.getByTestId('round-standing')).toHaveText('Bij t/m gisteren');
  // The files connect, but the EUR 1.000,00 the account began with is not in the books.
  await expect(page.getByTestId('round-balance')).toHaveText('Bestanden sluiten aan');
  const ledger = page.getByTestId('round-ledger-mismatch');
  await expect(ledger).toContainText('Je boekhouding wijkt EUR 1.000,00 af van de bank.');
  await expect(ledger).toContainText('bij de bank EUR 1.209,00 en in je boekhouding EUR 0,00, met nog EUR 209,00 te verwerken.');
  await expect(ledger).toContainText(`Het verschil was er op ${longDate(ago(4))} al`);
  await expect(ledger).toContainText('Instellingen, Boekhouding importeren');
  await expect(page.getByTestId('round-account').getByTestId('bank-mark')).toHaveAttribute('data-bank', 'rabobank');
  await expect(page.getByTestId('round-total')).toContainText('4 transacties te verwerken');
  // The steps start closed, and open and close with the keyboard. One panel at a time.
  const how = page.getByRole('button', { name: 'Hoe download ik dit?' });
  await expect(how).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('bank-guide')).toBeHidden();
  await how.focus();
  await page.keyboard.press('Enter');
  await expect(how).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('bank-guide')).toBeVisible();
  const reminder = page.getByRole('button', { name: 'Herinnering: elke maand' });
  await reminder.focus();
  await page.keyboard.press('Space');
  await expect(reminder).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('bank-guide')).toBeHidden();
  await page.keyboard.press('Space');
  await expect(page.getByLabel('Herinnering', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: /Geen transacties meer/ })).toHaveCount(0);
  await expectNoSidewaysScroll(page);
});

test('a file of bunq has no balance: the app says until when, and not that it is right', async ({ page }) => {
  await signUp(page);
  await upload(page, [{ name: 'bunq.csv', mimeType: 'text/csv', buffer: readFileSync('tests/fixtures/bank/bunq.csv') }]);
  await expect(page.getByTestId('count-new')).toHaveText('6');
  await expect(page.getByTestId('round-standing')).toContainText('Bij t/m 4 februari 2026');
  await expect(page.getByTestId('round-balance')).toHaveCount(0);
  await expect(page.getByTestId('round-mismatch')).toHaveCount(0);
});

test('a missing period is named, and gone after it is downloaded again', async ({ page }) => {
  await signUp(page);
  const first: CamtStatement = { account: IBAN, from: ago(30), to: ago(21), openingCents: 0, txs: [tx(30, 1_000)] };
  const missing: CamtStatement = { account: IBAN, from: ago(20), to: ago(11), openingCents: 1_000, txs: [tx(15, 2_500)] };
  const last: CamtStatement = { account: IBAN, from: ago(10), to: ago(1), openingCents: 3_500, txs: [tx(5, -500)] };

  await upload(page, [camtFile(first)]);
  await upload(page, [camtFile(last)]);
  const mismatch = page.getByTestId('round-mismatch');
  await expect(mismatch).toContainText('Er mist iets tussen');
  await expect(mismatch).toContainText(`en ${longDate(ago(11))}.`);
  await expect(mismatch).toContainText('Download die periode opnieuw.');
  await expect(mismatch).toContainText('(verschil EUR 25,00)');
  await expect(page.getByTestId('round-standing')).toHaveText('Ingelezen t/m gisteren');
  await expect(page.getByTestId('bank-guide')).toBeHidden();
  // The balance block says it, so the warning of the file itself is left out here.
  await expect(page.getByTestId('import-results').locator('[data-code="continuity_mismatch"]')).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });

  await upload(page, [camtFile(missing)]);
  await expect(mismatch).toHaveCount(0);
  await expect(page.getByTestId('round-balance')).toHaveText('Saldo klopt');
  await expect(page.getByTestId('round-ledger-mismatch')).toHaveCount(0);
  await expect(page.getByTestId('import-result')).toContainText(`${camtFile(missing).name}: 1 nieuw`);
});

test('two files that share a day: the import warns, a later file shows what is missing, and the whole day adds it (B246)', async ({ page }) => {
  await signUp(page);
  const part = (name: string, openingCents: number, count: number) => ({ ...camtFile({ account: IBAN, from: ago(2), openingCents, txs: Array.from({ length: count }, () => tx(2, -5_000)) }), name });
  await upload(page, [part('ochtend.xml', 100_000, 1), part('avond.xml', 95_000, 1)]);
  const mismatch = page.getByTestId('round-mismatch');
  const warning = page.getByTestId('import-results').locator('[data-code="part_day_duplicate"]');
  // The balance block has nothing to say on the day itself.
  await expect(warning).toContainText('1 transactie van EUR -50,00 overgeslagen als dubbel');
  await expect(page.getByTestId('round-balance')).toHaveText('Bestanden sluiten aan');
  await expect(mismatch).toHaveCount(0);
  await expectNoSidewaysScroll(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: test.info().outputPath('part-day.png'), fullPage: true });

  await upload(page, [camtFile({ account: IBAN, from: ago(1), openingCents: 90_000, txs: [] })]);
  await expect(mismatch).toContainText(`Er mist iets op ${longDate(ago(2))}. Download die periode opnieuw. In één bestand met hele dagen, of als zip van de bank.`);
  await expect(mismatch).toContainText('(verschil EUR 50,00)');

  await upload(page, [part('hele-dag.xml', 100_000, 2)]);
  await expect(page.getByTestId('import-result')).toContainText('hele-dag.xml: 1 nieuw');
  await expect(mismatch).toHaveCount(0);
  await expect(page.getByTestId('round-balance')).toHaveText('Bestanden sluiten aan');
});

test('more than five files are summed up, and the broken one is named', async ({ page }) => {
  await signUp(page);
  const files = dailyFiles(IBAN, 0, [7, 6, 5, 4, 3, 2].map((d) => tx(d, 100))).map((f) => ({ name: f.name, mimeType: 'application/xml', buffer: Buffer.from(f.data) }));
  await upload(page, [...files, { name: 'kapot.xml', mimeType: 'application/xml', buffer: Buffer.from('<nee>') }]);
  await expect(page.getByTestId('import-summary')).toContainText('6 bestanden: 6 nieuw');
  await expect(page.getByTestId('count-new')).toHaveText('6');
  await expect(page.getByTestId('import-result')).toHaveCount(0);
  await expect(page.getByTestId('import-error')).toContainText('kapot.xml');
});

test('confirming that nothing happened brings the account up to yesterday', async ({ page }) => {
  await signUp(page);
  await upload(page, [camtFile({ account: IBAN, from: ago(10), openingCents: 0, txs: [tx(10, 100)] })]);
  await expect(page.getByTestId('round-standing')).toHaveText(`Bij t/m ${longDate(ago(10))}9 dagen achter`);
  await expect(page.getByTestId('bank-guide')).toBeHidden();
  await page.getByRole('button', { name: `Geen transacties meer na ${longDate(ago(10))}` }).click();
  await expect(page.getByTestId('round-standing')).toHaveText('Bij t/m gisteren');
  await expect(page.getByRole('button', { name: /Geen transacties meer/ })).toHaveCount(0);
});

test('the reminder shows on the dashboard until it is switched off, and gives a calendar file', async ({ page }) => {
  await signUp(page);
  // Longer ago than the end of any previous month.
  await upload(page, [camtFile({ account: IBAN, from: ago(70), openingCents: 0, txs: [tx(70, 100)] })]);
  await page.goto('/');
  const due = page.getByTestId('bank-round-due');
  await expect(due).toContainText('Tijd om je bank bij te werken');
  await expect(due).toContainText(`: bij t/m ${longDate(ago(70))}`);
  await due.getByRole('link', { name: 'Bank bijwerken' }).click();
  await expect(page).toHaveURL(/\/bank\/bijwerken$/);

  await page.getByRole('button', { name: 'Herinnering: elke maand' }).click();
  const link = page.getByRole('link', { name: 'Zet in je agenda' });
  const ics = await page.request.get((await link.getAttribute('href'))!);
  expect(ics.headers()['content-type']).toContain('text/calendar');
  expect(ics.headers()['content-disposition']).toContain('attachment');
  expect(await ics.text()).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=1');

  await page.getByLabel('Herinnering', { exact: true }).selectOption({ label: 'Niet' });
  await expect(page.getByRole('button', { name: 'Herinnering: uit' })).toBeVisible();
  await expect(link).toHaveCount(0);
  await expect(async () => {
    await page.goto('/');
    await expect(page.getByTestId('dashboard')).toBeVisible();
    await expect(due).toHaveCount(0, { timeout: 500 });
  }).toPass();
});
