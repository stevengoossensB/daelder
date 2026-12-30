import { expect, test } from '@playwright/test';
import { bookInvoice, prepareInvoicing } from './bookkeeping';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// Reports on a throwaway administration with one booked invoice (EUR 200,00 + EUR 42,00 VAT in Q1 of last year).

const YEAR = new Date().getFullYear() - 1;

test('reports, drill-down, exports and dashboard', async ({ page }) => {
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

  // A budget for the year after, started from this one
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

  // Exports: CSV zip and documents zip download non-empty files
  await page.goto('/rapporten/export');
  for (const name of ['Alle tabellen als CSV (zip)', 'Alle documenten als zip']) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    const path = await download.path();
    const { statSync } = await import('node:fs');
    expect(statSync(path).size).toBeGreaterThan(0);
  }
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Jaaroverzicht als pdf' }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
});
