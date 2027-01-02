import { readFileSync } from 'node:fs';
import { readZip } from '../helpers/zip';
import { expect, test } from './test';
import { bookInvoice, prepareInvoicing } from './bookkeeping';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// Reports on a throwaway administration with one booked invoice (EUR 200,00 + EUR 42,00 VAT in Q1 of last year).

const YEAR = new Date().getFullYear() - 1;

test('reports, drill-down, exports and dashboard', async ({ page }) => {
  // Many screens, and the development server builds each of them on the first visit.
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await prepareInvoicing(page);
  const invoiceId = await bookInvoice(page, `${YEAR}-02-15`);

  // Dashboard: the four cards
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  for (const id of ['card-vat', 'card-bank', 'card-purchases', 'card-sales']) await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId('bank-unprocessed')).toHaveText('0');
  await expect(page.getByTestId('sales-open')).toContainText('1');
  await expect(page.getByTestId('sales-overdue')).toContainText('1');
  await expect(page.getByTestId('sales-open')).toContainText('EUR 242,00');

  // VAT overview: rubric 1a with the amounts, drill-down to the line
  await page.goto(`/rapporten/btw?jaar=${YEAR}&kwartaal=1`);
  const row = page.getByTestId('rubric-row-1a');
  await expect(row).toContainText('Leveringen/diensten belast met hoog tarief');
  await expect(page.getByTestId('rubric-1a-base')).toHaveText('EUR 200,00');
  await expect(page.getByTestId('rubric-1a-vat')).toHaveText('EUR 42,00');
  await expect(page.getByTestId('vat-due5a')).toHaveText('EUR 42,00');
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 42,00');
  await page.getByTestId('rubric-1a-base').click();
  const drill = page.getByTestId('vat-drilldown');
  await expect(drill).toBeVisible();
  await expect(drill.getByTestId('drill-line')).toHaveCount(1);
  await expect(drill.getByTestId('drill-total')).toHaveText('EUR 200,00');
  await expect(drill.getByTestId('drill-line').getByRole('link', { name: 'Verkoopfactuur' })).toHaveAttribute('href', `/verkoop/${invoiceId}`);
  await expect(page.getByTestId('icp-list')).toBeVisible();

  // The next quarter is empty
  await page.goto(`/rapporten/btw?jaar=${YEAR}&kwartaal=2`);
  await expect(page.getByTestId('vat-total')).toHaveText('EUR 0,00');

  // Profit and loss and balance sheet
  await page.goto(`/rapporten/winst-verlies?jaar=${YEAR}`);
  await expect(page.getByTestId('pl-revenue')).toHaveText('EUR 200,00');
  await expect(page.getByTestId('pl-result')).toHaveText('EUR 200,00');
  await page.goto(`/rapporten/balans?datum=${YEAR}-12-31`);
  await expect(page.getByTestId('balance-status')).toHaveText('De balans is in evenwicht.');
  await expect(page.getByTestId('balance-warning')).toHaveCount(0);
  await expect(page.getByTestId('balance-current-result')).toContainText('Resultaat lopend boekjaar');
  await expect(page.getByTestId('balance-assets')).toHaveText('EUR 242,00');
  await expect(page.getByTestId('balance-passiva')).toHaveText('EUR 242,00');

  // The year after shows this one next to it; the first year has nothing to compare with.
  await expect(page.getByTestId('balance-assets-before')).toHaveCount(0);
  await page.goto(`/rapporten/balans?datum=${YEAR + 1}-12-31`);
  await expect(page.getByTestId('balance-assets-before')).toHaveText('EUR 242,00');
  await page.goto(`/rapporten/winst-verlies?jaar=${YEAR + 1}`);
  await expect(page.getByTestId('pl-revenue')).toHaveText('EUR 0,00');
  await expect(page.getByTestId('pl-revenue-before')).toHaveText('EUR 200,00');
  await expect(page.getByTestId('pl-comparison')).toContainText(`31-12-${YEAR}`);

  // Open items, trial balance, journal and ledger card
  await page.goto('/rapporten/openstaande-posten');
  await expect(page.getByTestId('open-receivables')).toHaveText('EUR 242,00');
  await expect(page.getByTestId('open-items').getByRole('row').filter({ hasText: 'Klant BV' })).toBeVisible();
  await page.goto(`/rapporten/kolommenbalans?jaar=${YEAR}`);
  await expect(page.getByTestId('tb-debit')).toHaveText('EUR 242,00');
  await expect(page.getByTestId('tb-credit')).toHaveText('EUR 242,00');
  await page.goto('/rapporten/journaal');
  await expect(page.getByTestId('journal-entry-item')).toHaveCount(1);
  await page.goto('/rapporten/grootboekkaart');
  await page.getByLabel('Rekening').selectOption({ label: '1100 - Debiteuren' });
  await page.getByLabel('Jaar').selectOption(String(YEAR));
  await page.getByRole('button', { name: 'Tonen' }).click();
  await expect(page.getByTestId('ledger-closing')).toHaveText('EUR 242,00');

  // Periods: Q1 open, with the close button present
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('quarter-status-1')).toHaveText('Open');
  await expect(page.getByTestId('close-quarter-1')).toBeVisible();

  // Making the invoice final kept its pdf, without anybody opening it.
  await expect.poll(async () => (await ownerQuery("select id from documents where sales_invoice_id = $1 and kind = 'sales_pdf'", [invoiceId])).length, { timeout: 20_000 }).toBe(1);

  // Exports: CSV zip and documents zip download files with something in them
  await page.goto('/rapporten/export');
  for (const name of ['Alle tabellen als CSV (zip)', 'Alle documenten als zip']) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    const files = [...readZip(readFileSync(await download.path())).keys()];
    expect(files.length).toBeGreaterThan(0);
    if (name === 'Alle documenten als zip') expect(files.filter((f) => f.startsWith('documenten/sales_pdf/'))).toHaveLength(1);
    await expect(page.getByTestId('export-notices')).toHaveCount(0);
  }
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Jaaroverzicht als pdf' }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
});

test('a budget, started from last year', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await prepareInvoicing(page);
  await bookInvoice(page, `${YEAR}-02-15`);
  await page.goto(`/rapporten/budget?jaar=${YEAR + 1}&maand=12`);
  await page.getByLabel('Meer of minder (%)').fill('10');
  await page.getByRole('button', { name: 'Budget invullen' }).click();
  await expect(page.getByTestId('budget-revenue-yearCents')).toHaveText('EUR 220,00');
  await expect(page.getByTestId('budget-revenue-lastYearCents')).toHaveText('EUR 200,00');
  await page.getByTestId('budget-row').getByRole('link').click();
  await expect(page.getByRole('heading', { name: `Budget ${YEAR + 1}, 8000 Omzet` })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Bedrag').fill('1.200,00');
  await page.getByRole('button', { name: 'Verdelen en bewaren' }).click();
  await expect(page).toHaveURL(new RegExp(`/rapporten/budget\\?jaar=${YEAR + 1}$`));
  await expect(page.getByTestId('budget-result-yearCents')).toHaveText('EUR 1.200,00');
});

test('a cash forecast with an amount of my own', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const day = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);

  await page.goto('/rapporten/kasprognose');
  await expect(page.getByTestId('forecast-opening')).toHaveText('EUR 0,00');
  await expect(page.getByTestId('forecast-unknown')).toContainText('Er is nog geen bankrekening');
  await page.waitForLoadState('networkidle');
  const form = page.getByTestId('expected-form');
  await form.getByLabel('Omschrijving').fill('Huur');
  await form.getByLabel('Bedrag').fill('800,00');
  await form.getByLabel('Datum').fill(day);
  await form.getByRole('button', { name: 'Toevoegen' }).click();
  await expect(page.getByTestId('expected-payments')).toContainText('Huur');
  await expect(page.getByTestId('forecast-items')).toContainText('Zelf toegevoegd');
  await expect(page.getByTestId('forecast-closing')).toHaveText('EUR -800,00');
  await expect(page.getByTestId('forecast-lowest')).toContainText('-800,00');

  // Changing it to money that comes in, and taking it away again
  await page.getByTestId('expected-payments').getByRole('link', { name: 'Huur' }).click();
  await expect(page.getByRole('heading', { name: 'Bedrag wijzigen' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await form.getByLabel('Richting').selectOption('in');
  await form.getByRole('button', { name: 'Wijziging bewaren' }).click();
  await expect(page.getByTestId('forecast-closing')).toHaveText('EUR 800,00');
  await page.getByTestId('expected-payments').getByRole('button', { name: 'Verwijderen' }).click();
  await expect(page.getByTestId('expected-payments')).toHaveCount(0);
  await expect(page.getByTestId('forecast-closing')).toHaveText('EUR 0,00');
});

test('the trial balance and the ledger card of a closed year, before closing and as booked', async ({ page }) => {
  // Closes four quarters and the year first.
  test.setTimeout(90_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  await prepareInvoicing(page);
  await bookInvoice(page, `${YEAR}-02-15`);
  const revenue = page.getByTestId('trial-balance').getByRole('row').filter({ hasText: '8000 Omzet' });
  const revenueClosing = revenue.getByRole('cell').last();
  const view = page.getByTestId('ledger-view');

  // While the year is open, the next one has its result on a row of its own, and no revenue yet.
  const earlierYears = page.getByTestId('tb-earlier-years');
  await page.goto(`/rapporten/kolommenbalans?jaar=${YEAR + 1}`);
  await expect(earlierYears.getByRole('cell').first()).toHaveText('Resultaat eerdere jaren (nog niet afgesloten)');
  await expect(earlierYears.getByRole('cell').last()).toHaveText('EUR -200,00');
  await expect(revenue).toHaveCount(0);

  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  for (const quarter of [1, 2, 3, 4]) {
    await page.getByTestId(`close-quarter-${quarter}`).click();
    await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
    await expect(page.getByTestId(`quarter-status-${quarter}`)).toHaveText('Btw afgesloten', { timeout: 20_000 });
  }
  await page.getByTestId('close-year').click();
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });
  const [closing] = await ownerQuery<{ no: string }>(
    "select e.entry_no::text as no from journal_entries e join administrations a on a.id = e.administration_id where a.name = $1 and e.source_type = 'year_close'",
    [administration],
  );

  // By default before closing: the account keeps its amount of the year, and so does its card.
  await page.goto(`/rapporten/kolommenbalans?jaar=${YEAR}`);
  await expect(revenueClosing).toHaveText('EUR -200,00');
  await expect(view).toContainText(`post ${closing!.no} van 31-12-${YEAR}`);
  await revenue.getByRole('link').click();
  await expect(page.getByTestId('ledger-closing')).toHaveText('EUR -200,00');
  await expect(view).toContainText(`post ${closing!.no} van 31-12-${YEAR}`);

  // As booked the closing entry brings it to 0, and the card opens in the same view.
  await page.goto(`/rapporten/kolommenbalans?jaar=${YEAR}`);
  await view.getByRole('link').click();
  await expect(revenueClosing).toHaveText('EUR 0,00');
  await expect(view).toContainText('Zoals geboekt');
  await revenue.getByRole('link').click();
  await expect(page.getByTestId('ledger-closing')).toHaveText('EUR 0,00');
  await expect(view).toContainText('Zoals geboekt');

  // And back again.
  await page.goBack();
  await expect(revenueClosing).toHaveText('EUR 0,00');
  await view.getByRole('link').click();
  await expect(revenueClosing).toHaveText('EUR -200,00');

  // The next year has no row of earlier years any more.
  await page.goto(`/rapporten/kolommenbalans?jaar=${YEAR + 1}`);
  await expect(page.getByTestId('trial-balance')).toContainText('0500 Eigen vermogen');
  await expect(earlierYears).toHaveCount(0);
});
