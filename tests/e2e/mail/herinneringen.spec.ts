import { expect, test } from '@playwright/test';
import { expectNoSidewaysScroll, newOwner } from '../access';
import { bookInvoice, prepareInvoicing } from '../bookkeeping';
import { address, ownerQuery, shot, waitMail } from './helpers';

// BE78: from the list of overdue invoices to a reminder for the customer.

test('a reminder goes out after a look at it, and the list knows', async ({ page }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await prepareInvoicing(page);
  const id = await bookInvoice(page, new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10));
  await ownerQuery("update administrations set email = 'info@mijnbedrijf.example' where name = $1", [administration]);
  const customer = address('herinnering');

  await page.goto('/verkoop');
  await page.getByRole('button', { name: 'Herinneringen' }).click();
  const item = page.getByTestId('reminder-item');
  await expect(item).toContainText('Eerste herinnering aan de beurt', { timeout: 30_000 });
  await expect(page.getByTestId('bank-state')).toContainText('nog geen bankgegevens');
  await shot(page, 'herinneringen');

  // Own days and an own text.
  await page.getByRole('button', { name: 'Dagen en teksten' }).click();
  const days = page.getByTestId('reminder-days');
  await days.getByLabel('Eerste herinnering, dagen na de vervaldatum').fill('5');
  await days.getByRole('button', { name: 'Dagen opslaan' }).click();
  await expect(days.getByTestId('form-success')).toHaveText('Dagen opgeslagen.');
  const text = page.getByTestId('text-first-nl');
  await text.getByLabel('Onderwerp').fill('Vergeten: {factuurnummer}');
  await text.getByRole('button', { name: 'Tekst opslaan' }).click();
  await expect(text.getByTestId('form-success')).toHaveText('Tekst opgeslagen.');
  await shot(page, 'herinneringen-instellingen');
  await page.getByRole('button', { name: 'Naar de herinneringen' }).click();

  await item.getByRole('button', { name: 'Herinnering mailen' }).click();
  const form = page.getByTestId('mail-form');
  await expect(page.getByTestId('reminder-open')).toContainText('242,00', { timeout: 30_000 });
  await expect(form.getByLabel('Onderwerp')).toHaveValue(/^Vergeten: /);
  await shot(page, 'herinnering-mailen');
  await form.getByLabel('Tekst').fill('Wil je dit nog betalen?');
  await form.getByLabel('Aan', { exact: true }).fill(customer);
  await form.getByRole('button', { name: 'Versturen' }).click();
  await expect(page).toHaveURL(new RegExp(`/verkoop/${id}$`), { timeout: 30_000 });
  await expect(page.getByTestId('mail-history-item')).toContainText('Eerste herinnering');
  await shot(page, 'factuur-met-herinnering');
  expect(await waitMail(customer, /Vergeten/)).toMatchObject({ text: 'Wil je dit nog betalen?', replyTo: 'info@mijnbedrijf.example' });

  await page.goto('/verkoop/herinneringen');
  await expect(item).toContainText('1 herinnering verstuurd');
  await expect(item).toContainText('De volgende kan vanaf');
  await expect(page.getByTestId('reminder-summary')).toContainText('nu geen herinnering aan de beurt');
  await page.setViewportSize({ width: 375, height: 800 });
  await expectNoSidewaysScroll(page);
  await page.goto('/instellingen/herinneringen');
  await expectNoSidewaysScroll(page);
});
