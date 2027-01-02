import { randomUUID } from 'node:crypto';
import { today as todayNl } from '../../src/core/today';
import { ownerDb } from '../../src/db/admin';
import { reopenPeriod } from '../../src/services/reopen';
import { bookInvoice, createEuCustomer, draftInvoice, prepareInvoicing } from './bookkeeping';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';
import { shot } from './mail/helpers';
import { type Page, expect, test } from './test';

// What happens to a correction on a closed VAT quarter: along in the next return after a choice (B251), or in a
// supplement (B252), and rubric 3b for the letter and the ICP return (B253). Only invented data.

const YEAR = new Date().getFullYear() - 1;
const Q1 = `Q1 ${YEAR}`;
const periods = `/rapporten/periodes?jaar=${YEAR}`;
const report = (quarter: number) => `/rapporten/btw?jaar=${YEAR}&kwartaal=${quarter}`;

async function signUp(page: Page) {
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);
  return user;
}

async function confirmClosing(page: Page, quarter: number) {
  await page.getByTestId(`close-quarter-${quarter}`).click();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId(`quarter-status-${quarter}`)).toHaveText('Btw afgesloten', { timeout: 20_000 });
}

/** Lines: account, side, amount, VAT code and customer. */
async function postMemoriaal(page: Page, date: string, lines: [account: string, side: 'Debet' | 'Credit', amount: string, code?: string, customer?: RegExp][], corrects?: string) {
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Datum', { exact: true }).fill(date);
  await page.getByLabel('Omschrijving', { exact: true }).fill('Btw kwartaal');
  for (const [i, [account, side, amount, code, customer]] of lines.entries()) {
    const n = i + 1;
    if (n > 2) await page.getByRole('button', { name: 'Regel toevoegen' }).click();
    await page.getByLabel(`Rekening regel ${n}`).selectOption({ label: account });
    await page.getByLabel(`${side} regel ${n}`).fill(amount);
    if (code) await page.getByLabel(`Btw-code regel ${n}`).selectOption({ label: code });
    if (customer) await page.getByLabel(`Klant regel ${n}`).selectOption(await page.getByLabel(`Klant regel ${n}`).locator('option', { hasText: customer }).getAttribute('value'));
  }
  if (corrects) await page.getByLabel('Verbetert de btw-aangifte over').selectOption(corrects);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
}

/** The screen at desktop width and on a phone, where nothing may scroll sideways. */
async function bothWidths(page: Page, name: string) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, `suppletie-${name}`);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, `suppletie-${name}-telefoon`);
  await page.setViewportSize({ width: 1280, height: 720 });
}

test('a forgotten receipt goes along in the next return, after a choice at closing', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page);
  await prepareInvoicing(page);
  await bookInvoice(page, `${YEAR}-02-15`);
  await page.goto(periods);
  await confirmClosing(page, 1);
  await confirmClosing(page, 2);
  // Without corrections there is nothing to choose. This tab stays open while the receipt is booked in another one.
  await expect(page.getByTestId('close-quarter-3')).toBeEnabled();
  await expect(page.getByTestId('waiting-corrections-3')).toHaveCount(0);

  const other = await page.context().newPage();
  const pdf = Buffer.from(`%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  await other.goto('/inkoop');
  await other.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(other).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await other.getByLabel('Factuurdatum').fill(`${YEAR}-02-12`);
  await other.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await other.getByLabel('Bedrag excl. btw regel 1').fill('400,00');
  await other.getByLabel('Btw-bedrag regel 1').fill('84,00');
  await other.getByRole('button', { name: 'Boeken', exact: true }).click();
  await other.getByTestId('confirm-vat-correction').getByRole('button', { name: 'Boeken als correctie' }).click({ timeout: 20_000 });
  await expect(other.getByTestId('vat-correction-note')).toHaveText(`Correctie op de btw-aangifte over ${Q1}`, { timeout: 20_000 });
  await other.close();

  // The open tab did not know: closing is refused, names the quarter and then shows the question.
  await page.getByTestId('close-quarter-3').click();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-3').getByTestId('form-error')).toContainText(`Kies eerst of de correcties op ${Q1} meegaan in deze aangifte.`, { timeout: 20_000 });
  const waiting = page.getByTestId(`waiting-${YEAR}-1`);
  await expect(waiting).toContainText(`Kies hier nog of de correcties op ${Q1} meegaan.`, { timeout: 20_000 });

  // The dashboard and the closed quarter say what waits.
  await page.goto('/');
  const notice = page.getByTestId(`vat-correction-${YEAR}-1`);
  await expect(notice).toContainText(`Op ${Q1} staat 1 correctie open, per saldo EUR 84,00 terug.`);
  await bothWidths(page, 'dashboard');
  await notice.getByRole('link', { name: 'Naar Periodes' }).click();
  const open = page.getByTestId('open-corrections-1');
  await expect(open).toContainText('5b: btw EUR 84,00', { timeout: 20_000 });
  await expect(open).toContainText('Per saldo EUR 84,00 terug.');
  await expect(open).toContainText(`Kan mee in de aangifte van Q3 ${YEAR}.`);
  await expect(page.getByTestId('quarter-payable-1')).toHaveText('EUR 42,00');
  await bothWidths(page, 'open');

  // No choice is made beforehand, and closing waits for it.
  const group = page.getByRole('group', { name: `Gaan de correcties op ${Q1} mee in de aangifte over kwartaal 3?` });
  const [along, left] = [group.getByRole('radio', { name: 'Meenemen in deze aangifte' }), group.getByRole('radio', { name: 'Niet meenemen' })];
  await expect(along).not.toBeChecked();
  await expect(left).not.toBeChecked();
  await expect(page.getByTestId('close-quarter-3')).toBeDisabled();
  await expect(page.getByTestId('choose-first-3')).toContainText(`Kies eerst of de correcties op ${Q1} meegaan.`);
  await expect(page.getByTestId('quarter-payable-3')).toHaveText('EUR 0,00');

  // With the keyboard: first not along, then along.
  await left.focus();
  await page.keyboard.press('Space');
  await expect(left).toBeChecked();
  await expect(page.getByTestId('close-quarter-3')).toBeEnabled();
  await expect(page.getByTestId('return-parts-3')).toHaveCount(0);
  await expect(page.getByTestId('quarter-payable-3')).toHaveText('EUR 0,00');
  await page.keyboard.press('ArrowUp');
  await expect(along).toBeChecked();
  await expect(page.getByTestId('quarter-payable-3')).toHaveText('EUR 84,00', { timeout: 20_000 });
  await expect(page.getByTestId('part-5b-vat').getByRole('cell')).toHaveText(['5b btw', '-', 'EUR 84,00', 'EUR 84,00']);
  await expect(page.getByTestId('return-parts-total-3')).toHaveText('EUR 84,00');
  await expect(page.getByTestId('close-quarter-3')).toBeEnabled();
  await bothWidths(page, 'keuze');

  await page.goto(report(3));
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 0,00');
  await expect(page.getByTestId(`vat-open-${YEAR}-1`)).toContainText('per saldo EUR 84,00 terug');
  await bothWidths(page, 'overzicht-open');

  await page.goto(periods);
  await along.check();
  await page.getByTestId('close-quarter-3').click();
  await expect(page.getByTestId('close-quarter-confirm-3')).toContainText('terug te vragen: EUR 84,00');
  await expect(page.getByTestId('close-quarter-confirm-3')).toContainText(`De correcties op ${Q1} gaan mee.`);
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-3')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('included-corrections-3')).toContainText(`correcties op ${Q1} (1 boeking), per saldo EUR 84,00 terug`);
  await expect(open).toHaveCount(0);

  // The report of the third quarter has them as a part of their own, and the first is still its return.
  await page.goto(report(3));
  await expect(page.getByTestId('vat-input5b')).toHaveText('EUR 84,00');
  await expect(page.getByTestId('rubric-corrections-5b')).toContainText('EUR 84,00');
  await expect(page.getByTestId('vat-open-corrections')).toHaveCount(0);
  await bothWidths(page, 'overzicht-meegenomen');
  await page.getByTestId('rubric-5b-vat').click();
  await expect(page.getByTestId('drill-corrects')).toContainText(`Correctie op ${Q1}`);
  await page.goto(report(1));
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 42,00');
  await expect(page.getByTestId('vat-input5b')).toHaveText('-');
  await page.goto('/');
  await expect(page.getByTestId('vat-corrections')).toHaveCount(0);
});

test('a forgotten invoice above EUR 1.000 takes a supplement, once the return has a filing date', async ({ page }) => {
  test.setTimeout(120_000);
  const { administration, email } = await signUp(page);
  await prepareInvoicing(page);
  // 1a EUR 10,000 with EUR 2,100 and 5b EUR 500.
  await postMemoriaal(page, `${YEAR}-02-10`, [
    ['0510 - Privéstortingen', 'Debet', '11600,00'],
    ['8000 - Omzet', 'Credit', '10000,00', 'V21 - Verkoop 21%'],
    ['1500 - Te betalen btw', 'Credit', '2100,00', 'V21 - Verkoop 21%'],
    ['1400 - Te vorderen btw', 'Debet', '500,00', 'I21 - Inkoop 21%'],
  ]);
  await page.goto(periods);
  await expect(page.getByTestId('quarter-payable-1')).toHaveText('EUR 1.600,00');
  await confirmClosing(page, 1);

  // 2 x EUR 2,500.
  await draftInvoice(page, `${YEAR}-02-20`);
  await page.getByLabel('Prijs regel 1').fill('2500,00');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('vat-correction-note')).toHaveText(`Correctie op de btw-aangifte over ${Q1}`, { timeout: 20_000 });

  await page.goto('/');
  await expect(page.getByTestId(`vat-correction-${YEAR}-1`)).toContainText(`Suppletie nodig over ${Q1}`);

  // No choice at the next closing: none goes along, and it does not stop closing.
  await page.goto(periods);
  const open = page.getByTestId('open-corrections-1');
  await expect(open).toContainText('1a: omzet EUR 5.000,00, btw EUR 1.050,00');
  await expect(open).toContainText('Suppletie nodig, uiterlijk');
  const waiting = page.getByTestId(`waiting-${YEAR}-1`);
  await expect(waiting).toContainText('er gaat niets van mee in deze aangifte');
  await expect(waiting.getByRole('radio')).toHaveCount(0);
  await expect(page.getByTestId('quarter-payable-2')).toHaveText('EUR 0,00');
  await expect(page.getByTestId('close-quarter-2')).toBeEnabled();

  await page.getByTestId('make-supplement-1').click();
  const form = page.getByTestId('supplement-form-1');
  await expect(form.getByTestId('supplement-row-1a').getByRole('cell').nth(1)).toHaveText('EUR 15.000,00');
  await expect(form.getByTestId('supplement-row-1a').getByRole('cell').nth(2)).toHaveText('EUR 3.150,00');
  await expect(form.getByTestId('supplement-row-5a').getByRole('cell').nth(2)).toHaveText('EUR 3.150,00');
  await expect(form.getByTestId('supplement-row-5b').getByRole('cell').nth(2)).toHaveText('EUR 500,00');
  await expect(form.getByTestId('supplement-total')).toHaveText('EUR 2.650,00');
  await expect(form.getByTestId('supplement-prior')).toHaveText('EUR 1.600,00');
  await expect(form.getByTestId('supplement-difference')).toHaveText('EUR 1.050,00');
  await expect(form.getByTestId('supplement-interest-free')).toHaveText(`31-03-${YEAR + 1}`);
  // After that day a supplement with an amount to pay says that interest is to be expected.
  await expect(form.getByTestId('supplement-interest')).toHaveCount(todayNl() > `${YEAR + 1}-03-31` ? 1 : 0);
  await expect(form).toContainText('volledige bedragen in, niet de verschillen');
  await expect(form).toContainText('Wacht met betalen tot de naheffingsaanslag er is.');
  await bothWidths(page, 'geblokkeerd');

  // The return has no filing date yet; the field is right there.
  await expect(form.getByTestId('close-supplement-1')).toBeDisabled();
  await expect(form.getByTestId('supplement-blocked-1')).toContainText(`Vul eerst de indieningsdatum van de aangifte over ${Q1} in.`);
  await form.getByLabel('Aangifte ingediend op').fill(`${YEAR}-04-20`);
  await form.getByRole('button', { name: 'Vastleggen' }).click();
  await expect(form.getByTestId('close-supplement-1')).toBeEnabled({ timeout: 20_000 });
  await expect(form.getByTestId('supplement-blocked-1')).toHaveCount(0);
  await expect(page.getByTestId('quarter-1')).toContainText(`aangifte gedaan op 20-04-${YEAR}`);
  await bothWidths(page, 'vrij');

  const close = async () => {
    await form.getByTestId('close-supplement-1').click();
    await expect(page.getByTestId('close-supplement-confirm-1')).toContainText('te betalen: EUR 1.050,00');
    await page.getByRole('button', { name: 'Ja, suppletie afsluiten' }).click();
    await expect(open).toHaveCount(0, { timeout: 20_000 });
  };
  await close();
  await expect(page.getByTestId('supplement-payable-1-1')).toHaveText('EUR 1.050,00');

  // Reopened with the script: named in the history, and the correction is open again.
  const [adm] = await ownerQuery<{ id: string }>('select id from administrations where name = $1', [administration]);
  const { db, close: closeDb } = ownerDb(process.env.DATABASE_OWNER_URL!);
  try {
    await reopenPeriod(db, { administrationId: adm!.id, email, reason: 'Te vroeg afgesloten', target: { kind: 'supplement', year: YEAR, quarter: 1 }, notFiled: true }, { confirm: true });
  } finally {
    await closeDb();
  }
  await page.reload();
  await expect(page.getByTestId('quarter-1').getByTestId('reopenings')).toContainText(/Suppletie 1 heropend op .*Reden: Te vroeg afgesloten/);
  await expect(page.getByTestId('supplement-1-1')).toHaveCount(0);
  await page.getByTestId('make-supplement-1').click();
  await close();

  const supplement = page.getByTestId('supplement-1-2');
  await expect(supplement).toContainText('nog niet ingediend, uiterlijk');
  await expect(supplement).toContainText('Wacht met betalen tot de naheffingsaanslag er is.');
  await expect(supplement.getByTestId('correction-entry')).toHaveCount(1);
  await bothWidths(page, 'afgesloten');
  // What goes on the form stays in sight until it is filed.
  await expect(supplement.getByTestId('supplement-total')).toBeVisible();
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
  await supplement.getByTestId('set-filed-on-supplement-1-2').click();
  await supplement.getByLabel('Suppletie ingediend op').fill(today);
  await supplement.getByRole('button', { name: 'Vastleggen' }).click();
  await expect(supplement).toContainText(`ingediend op ${today.split('-').reverse().join('-')}`, { timeout: 20_000 });
  await expect(supplement.getByTestId('set-filed-on-supplement-1-2')).toHaveCount(0);
  await expect(page.getByTestId('quarter-payable-1')).toHaveText('EUR 1.600,00');

  // The report shows the return itself, with the supplement apart.
  await page.goto(report(1));
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 1.600,00');
  await expect(page.getByTestId('vat-supplements')).toContainText(`Suppletie 2 over ${Q1}`);
  await expect(page.getByTestId('vat-supplements')).toContainText('EUR 1.050,00 te betalen');
  await bothWidths(page, 'overzicht-suppletie');
  await page.goto(periods);
  await supplement.getByRole('link', { name: 'Boeking in het journaal' }).click();
  await expect(page.getByTestId('journal-entry-item').first()).toContainText(`Btw-suppletie ${Q1}`, { timeout: 20_000 });
});

test('a correction on rubric 3b alone gives the amounts for the letter and a line for the ICP return, and no question', async ({ page }) => {
  test.setTimeout(90_000);
  await signUp(page);
  await createEuCustomer(page);
  await page.goto(periods);
  await confirmClosing(page, 1);
  await postMemoriaal(page, `${YEAR}-05-10`, [['0510 - Privéstortingen', 'Debet', '125,00'], ['8000 - Omzet', 'Credit', '125,00', 'VEUD - Verkoop diensten EU, btw verlegd', /^Kunde GmbH/]], Q1);

  await page.goto(periods);
  await expect(page.getByTestId('rubric-3b-filed')).toHaveText('EUR 0,00');
  await expect(page.getByTestId('rubric-3b-correct')).toHaveText('EUR 125,00');
  await expect(page.getByTestId('rubric-3b-1')).toContainText('Central Liaison Office');
  await expect(page.getByTestId('make-supplement-1')).toHaveCount(0);
  await bothWidths(page, 'rubriek-3b');
  await expect(page.getByTestId(`waiting-${YEAR}-1`)).toContainText('Ze tellen na het afsluiten als verwerkt.');
  await confirmClosing(page, 2);
  await expect(page.getByTestId('open-corrections-1')).toHaveCount(0);

  await page.goto(report(2));
  await expect(page.getByTestId('rubric-3b-base')).toHaveCount(0);
  const line = page.getByTestId('icp-correction');
  await expect(line).toHaveCount(1);
  await expect(line).toContainText(Q1);
  await expect(line).toContainText('DE123456789');
  await expect(line.getByRole('cell').last()).toHaveText('+EUR 125,00');
  await bothWidths(page, 'opgaaf-icp');
});
