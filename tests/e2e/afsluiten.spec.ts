import { expect, test } from './test';
import { draftInvoice, bookInvoice, prepareInvoicing } from './bookkeeping';
import { ownerDb } from '../../src/db/admin';
import { reopenPeriod } from '../../src/services/reopen';
import { camtBytes } from '../helpers/camt';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

const YEAR = new Date().getFullYear() - 1;

test('close a VAT quarter, book a new invoice in it as a correction, and post a memoriaal entry', async ({ page }) => {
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

  // A new invoice with VAT in the closed quarter becomes a correction on it, and the confirmation says so (B250)
  await draftInvoice(page, `${YEAR}-03-10`);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('confirm-finalize')).toContainText('boekt daarom een correctie op die aangifte');
  await page.getByRole('button', { name: 'Ja, definitief maken' }).click();
  await expect(page.getByTestId('invoice-number')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('vat-correction-note')).toHaveText(`Correctie op de btw-aangifte over Q1 ${YEAR}`);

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

test('a bank balance that differs from the books is shown before closing, and does not stop it', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/bank/bijwerken');
  const buffer = Buffer.from(camtBytes({ account: 'NL00RABO0999999901', from: `${YEAR}-01-01`, to: `${YEAR}-04-10`, openingCents: 100_000 }));
  await page.getByTestId('import-input').setInputFiles([{ name: 'kwartaal.xml', mimeType: 'application/xml', buffer }]);
  await expect(page.getByTestId('round-ledger-mismatch')).toBeVisible({ timeout: 30_000 });

  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  const quarter = page.getByTestId('bank-balances-1');
  await expect(quarter).toContainText(`Banksaldo op 31-03-${YEAR}`);
  await expect(quarter).toContainText('verschil van EUR 1.000,00. Bij de bank EUR 1.000,00, in je boekhouding EUR 0,00.');
  await expect(quarter).toContainText('Instellingen, Boekhouding importeren');
  await expect(quarter).toContainText('Dit houdt het afsluiten niet tegen.');
  await expect(page.getByTestId('bank-balances-year')).toContainText('Het saldo bij de bank is niet bekend');
  await page.getByTestId('close-quarter-1').click();
  await expect(quarter).toBeVisible();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  // The files end in April: for the next quarter the user has to look at the statement.
  await expect(page.getByTestId('bank-balances-2')).toContainText('vergelijk het zelf met je bankafschrift');
});

test('what stays on Kruisposten is named before closing a quarter and the year, with a link, and does not stop it (B247)', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await page.goto('/bank/bijwerken');
  const buffer = Buffer.from(camtBytes({ account: 'NL00RABO0999999901', from: `${YEAR}-01-01`, to: `${YEAR}-12-31`, openingCents: 100_000, txs: [{ date: `${YEAR}-03-31`, amountCents: -25_000, name: 'Spaarrekening' }] }));
  await page.getByTestId('import-input').setInputFiles([{ name: 'jaar.xml', mimeType: 'application/xml', buffer }]);
  await expect(page.getByTestId('round-account')).toBeVisible({ timeout: 30_000 });
  await page.goto('/bank/verwerken');
  await page.getByRole('button', { name: /Tussen eigen rekeningen/ }).click();
  await expect(page.getByTestId('tx-empty')).toBeVisible();

  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  const text = `Op 31 maart ${YEAR} staat er nog EUR 250,00 op Kruisposten. Dat kan kloppen`;
  const quarter = page.getByTestId('clearing-balances-1');
  await expect(quarter).toContainText(text);
  await expect(quarter).toContainText('Dit houdt het afsluiten niet tegen.');
  // A later quarter says it when it is its turn.
  await expect(page.getByTestId('clearing-balances-2')).toHaveCount(0);
  await expect(page.getByTestId('clearing-balances-year')).toContainText(`Op 31 december ${YEAR} staat er nog EUR 250,00 op Kruisposten.`);
  await quarter.getByRole('link', { name: 'Grootboekkaart Kruisposten' }).click();
  await expect(page.getByRole('heading', { name: '1090 Kruisposten' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('ledger-card')).toContainText('250,00');

  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  for (const q of [1, 2, 3, 4]) {
    await page.getByTestId(`close-quarter-${q}`).click();
    await expect(page.getByTestId(`close-quarter-warning-${q}`)).toContainText('staat er nog EUR 250,00 op Kruisposten.');
    await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
    await expect(page.getByTestId(`quarter-status-${q}`)).toHaveText('Btw afgesloten', { timeout: 20_000 });
  }
  await page.getByTestId('close-year').click();
  await expect(page.getByTestId('close-year-warning')).toContainText(`Let op. Op 31 december ${YEAR} staat er nog EUR 250,00 op Kruisposten.`);
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });
  await expect(page.getByTestId('clearing-balances-year')).toHaveCount(0);
});

test('closing a quarter names a later draft whose VAT belongs in it, with a link, and does not stop (B240)', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await prepareInvoicing(page);
  const id = await draftInvoice(page, `${YEAR}-04-10`);
  await page.getByLabel('Leverdatum').fill(`${YEAR}-02-20`);
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(async () => {
    const [row] = await ownerQuery<{ delivery: string }>('select delivery_date::text as delivery from sales_invoices where id = $1', [id]);
    expect(row?.delivery).toBe(`${YEAR}-02-20`);
  }).toPass({ timeout: 20_000 });

  const periods = `/rapporten/periodes?jaar=${YEAR}`;
  await page.goto(periods);
  const notice = page.getByTestId('late-drafts-1');
  await expect(notice).toContainText('1 conceptfactuur met een latere datum hoort met de btw in dit kwartaal.');
  await expect(notice).toContainText(`geleverd op 20-02-${YEAR}, factuurdatum 10-04-${YEAR}, uiterlijk te versturen op 15-03-${YEAR}.`);
  await expect(notice).toContainText('Maak dit concept definitief voordat je dit kwartaal afsluit.');
  await expect(notice).toContainText('Dit houdt het afsluiten niet tegen.');
  await expect(page.getByTestId('late-drafts-2')).toHaveCount(0);
  await notice.getByRole('link', { name: 'Klant BV, EUR 242,00' }).click();
  await expect(page).toHaveURL(new RegExp(`/verkoop/${id}$`), { timeout: 20_000 });

  await page.goto(periods);
  await page.getByTestId('close-quarter-1').click();
  await expect(page.getByTestId('close-quarter-warning-1')).toContainText('Let op. 1 conceptfactuur met een latere datum hoort met de btw in dit kwartaal. Maak dit concept definitief');
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await expect(notice).toHaveCount(0);
  // Without such a draft the confirmation has no warning.
  await page.getByTestId('close-quarter-2').click();
  await expect(page.getByTestId('close-quarter-confirm-2')).toBeVisible();
  await expect(page.getByTestId('close-quarter-warning-2')).toHaveCount(0);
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
  await expect(page.getByTestId('entry-warnings')).toContainText('veranderen de btw samen met meer dan EUR 1.000');
  await page.reload();
  await expect(page.getByTestId('entry-warnings')).toContainText('veranderen de btw samen met meer dan EUR 1.000');
  // Reversed on the same day: no effect left, so no warning either
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('entry-reversed')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('entry-warnings')).toHaveCount(0);
});

test('reversing a memoriaal proposes its own date, and today with an explanation once its quarter is closed (B242)', async ({ page }) => {
  test.slow();
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const post = async () => {
    await page.goto('/memoriaal/nieuw');
    await page.getByLabel('Datum', { exact: true }).fill(`${YEAR}-03-20`);
    await page.getByLabel('Omschrijving', { exact: true }).fill('Btw vergeten');
    await page.getByLabel('Rekening regel 1').selectOption({ label: '0510 - Privéstortingen' });
    await page.getByLabel('Debet regel 1').fill('21,00');
    await page.getByLabel('Rekening regel 2').selectOption({ label: '1500 - Te betalen btw' });
    await page.getByLabel('Btw-code regel 2').selectOption({ label: 'V21 - Verkoop 21%' });
    await page.getByLabel('Credit regel 2').fill('21,00');
    await page.getByRole('button', { name: 'Definitief maken' }).click();
    await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
  };
  const dates = () =>
    ownerQuery<{ date: string; vat_date: string }>(
      'select e.date::text, e.vat_date::text from journal_entries e join administrations a on a.id = e.administration_id where a.name = $1 and e.manual_entry_id is not null and e.reverses_entry_id is not null order by e.entry_no',
      [administration],
    );
  const box = page.getByTestId('reverse-box');

  await post();
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  await expect(box.getByLabel('Datum tegenboeking')).toHaveValue(`${YEAR}-03-20`);
  await expect(page.getByTestId('reverse-notice')).toHaveCount(0);
  // A later date moves the entry, not the VAT.
  await box.getByLabel('Datum tegenboeking').fill(`${YEAR}-04-05`);
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('entry-reversed')).toBeVisible({ timeout: 20_000 });
  expect(await dates()).toEqual([{ date: `${YEAR}-04-05`, vat_date: `${YEAR}-03-20` }]);

  await post();
  const url = page.url();
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await page.getByTestId('close-quarter-1').click();
  await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });
  await page.goto(url);
  await page.getByRole('button', { name: 'Tegenboeken' }).click();
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Amsterdam' });
  await expect(box.getByLabel('Datum tegenboeking')).toHaveValue(today);
  await expect(page.getByTestId('reverse-notice')).toContainText('De tegenboeking wordt een correctie op die aangifte.');
  await page.screenshot({ path: test.info().outputPath('memoriaal-reverse.png'), fullPage: true });
  await page.getByRole('button', { name: 'Ja, tegenboeken' }).click();
  await expect(page.getByTestId('entry-reversed')).toBeVisible({ timeout: 20_000 });
  // The VAT of a correction counts in the first quarter without a return (B250).
  expect((await dates())[1]).toEqual({ date: today, vat_date: `${YEAR}-06-30` });
});
