import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { newOwner } from './access';
import { bookInvoice, prepareInvoicing } from './bookkeeping';
import { addVirtualAuthenticator, ownerQuery } from './helpers';
import { startManagementLink } from './management';

// SPEC.md point 15: an administration from its start link to the last booking, asked for by another program.

const YEAR = new Date().getFullYear();
let link: Awaited<ReturnType<typeof startManagementLink>>;
test.beforeAll(async () => {
  link = await startManagementLink(test.info().project.use.baseURL!);
});
test.afterAll(() => link?.stop());

const pathOf = (startLink: unknown) => {
  const url = new URL(startLink as string);
  return url.pathname + url.search;
};

test('start link, first setup, booking, read-only, exporting, released and booking again', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const name = `Buitenkans ${randomUUID().slice(0, 8)}`;
  const made = await link.ask('POST', '/v1/administrations', { name: 'Eva Eigenaar', email: `e2e-start-${randomUUID().slice(0, 8)}@example.test` });
  expect(made.status).toBe(200);
  const administration = `/v1/administrations/${made.body.administrationId as string}`;

  await addVirtualAuthenticator(page);
  await page.goto(pathOf(made.body.startLink));
  await expect(page.getByRole('heading', { name: 'Aan de slag' })).toBeVisible();
  await expect(page.getByText('nodigt je uit')).toHaveCount(0);
  await page.getByRole('button', { name: 'Passkey aanmaken' }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Naam', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByLabel('Startdatum').fill('');
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(name, { timeout: 20_000 });
  await prepareInvoicing(page);
  const invoice = await bookInvoice(page, `${YEAR}-02-01`);
  expect((await link.ask('GET', administration)).body).toMatchObject({ exists: true, startLinkUsed: true, readOnlySince: null });

  // The link is used up for anybody else.
  const other = await (await browser.newContext()).newPage();
  await other.goto(pathOf(made.body.startLink));
  await expect(other.getByRole('heading', { name: 'Uitnodiging ongeldig' })).toBeVisible();
  await other.context().close();

  expect((await link.ask('PUT', `${administration}/read-only`, { on: true })).status).toBe(200);
  await page.goto('/verkoop/nieuw');
  await expect(page.getByTestId('read-only-banner')).toContainText('Alleen-lezen sinds');
  await expect(page.getByRole('button', { name: 'Concept maken' })).toHaveCount(0);
  await page.goto('/rapporten/export');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /tabellen/i }).click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  expect(await link.ask('DELETE', administration)).toMatchObject({ status: 409, body: { error: 'too_early' } });

  expect((await link.ask('PUT', `${administration}/read-only`, { on: false })).body).toEqual({ readOnlySince: null });
  expect(await bookInvoice(page, `${YEAR}-02-02`)).not.toBe(invoice);
  await expect(page.getByTestId('read-only-banner')).toHaveCount(0);
});

test('somebody with an account opens the new administration with their own passkey', async ({ page }) => {
  test.setTimeout(90_000);
  const { email } = await newOwner(page);
  const made = await link.ask('POST', '/v1/administrations', { name: 'E2E', email });
  // Not signed in: the link asks for the passkey and offers no new one.
  await page.context().clearCookies();
  await page.goto(pathOf(made.body.startLink));
  await expect(page.getByText(`Er is al een account voor ${email}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Passkey aanmaken' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Inloggen met passkey' }).click();
  await page.getByRole('button', { name: 'Administratie openen' }).click({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  const mine = await ownerQuery<{ role: string }>('select m.role from memberships m join auth.users u on u.id = m.user_id where u.email = $1', [email]);
  expect(mine).toEqual([{ role: 'owner' }, { role: 'owner' }]);
});
