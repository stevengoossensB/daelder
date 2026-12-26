import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { ingCsv } from '../helpers/bank';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// Issue 19: smaller problems in the screens. All data is invented.

const YEAR = new Date().getFullYear();

async function signUp(page: Page): Promise<string> {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);
  const [row] = await ownerQuery<{ id: string }>('select id from administrations where name = $1', [administration]);
  return row!.id;
}

test('contacts and products get a next page, and the choices on an invoice list everything', async ({ page }) => {
  test.setTimeout(90_000);
  const administration = await signUp(page);
  await ownerQuery(
    `insert into contacts (administration_id, company_name, city, is_customer, archived_at)
     select $1, 'Relatie ' || lpad(n::text, 3, '0'), 'Zeist', true, case when n = 1 then now() end from generate_series(1, 102) n order by n`,
    [administration],
  );
  await ownerQuery(
    `insert into products (administration_id, name, unit_price_cents, vat_code_id, revenue_account_id)
     select $1, 'Dienst ' || lpad(n::text, 3, '0'), 100,
            (select id from vat_codes where administration_id = $1 and code = 'V21'),
            (select id from ledger_accounts where administration_id = $1 and code = '8000')
       from generate_series(1, 101) n order by n`,
    [administration],
  );

  // Search term and the archive choice stay on the next page.
  await page.goto('/contacten?q=Zeist&archief=1');
  await expect(page.getByRole('link', { name: 'Relatie 001' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Relatie 102' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volgende pagina' }).click();
  await expect(page.getByRole('link', { name: 'Relatie 102' })).toBeVisible();
  await expect(page.getByLabel('Zoeken')).toHaveValue('Zeist');
  await expect(page.getByLabel('Toon gearchiveerd')).toBeChecked();
  expect(new URL(page.url()).searchParams.get('q')).toBe('Zeist');
  expect(new URL(page.url()).searchParams.get('archief')).toBe('1');

  await page.goto('/producten');
  await expect(page.getByRole('link', { name: 'Dienst 101' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Volgende pagina' }).click();
  await expect(page.getByRole('link', { name: 'Dienst 101' })).toBeVisible();

  await page.goto('/verkoop/nieuw');
  await expect(page.getByLabel('Klant').locator('option', { hasText: 'Relatie 102' })).toHaveCount(1);
  await page.getByLabel('Klant').selectOption({ label: 'Relatie 102' });
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page).toHaveURL(/\/verkoop\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByLabel('Product regel 1').locator('option', { hasText: 'Dienst 101' })).toHaveCount(1);
});

/** A new memoriaal of two lines on the accounts whose label starts with these codes. */
async function fillEntry(page: Page, debit: string, credit: string): Promise<void> {
  await page.goto('/memoriaal/nieuw');
  await page.getByLabel('Omschrijving', { exact: true }).fill('Correctie');
  for (const [n, code] of [[1, debit], [2, credit]] as const) {
    const select = page.getByLabel(`Rekening regel ${n}`);
    const value = await select.locator('option', { hasText: new RegExp(`^${code} - `) }).getAttribute('value');
    await select.selectOption(value!);
  }
  await page.getByLabel('Debet regel 1').fill('10,00');
  await page.getByLabel('Credit regel 2').fill('10,00');
}

test('a refused posting of a new memoriaal keeps its message on the saved draft', async ({ page }) => {
  await signUp(page);
  // Debiteuren without a reference: the draft is saved, posting is refused.
  await fillEntry(page, '1100', '4200');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Memoriaalboeking (concept)' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('form-error')).toContainText('Debiteuren verwijst naar een verkoopfactuur');
});

test('a second tab cannot overwrite a memoriaal draft', async ({ page, context }) => {
  await signUp(page);
  await fillEntry(page, '4200', '4200');
  await page.getByRole('button', { name: 'Concept opslaan' }).click();
  await expect(page).toHaveURL(/\/memoriaal\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.getByLabel('Omschrijving', { exact: true })).toHaveValue('Correctie');

  await page.getByLabel('Omschrijving', { exact: true }).fill('Eerste tab');
  await page.getByRole('button', { name: 'Concept opslaan' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  // The own save moves the version along.
  await page.getByRole('button', { name: 'Concept opslaan' }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
  await expect(page.getByTestId('form-error')).toHaveCount(0);

  await other.getByLabel('Omschrijving', { exact: true }).fill('Tweede tab');
  await other.getByRole('button', { name: 'Concept opslaan' }).click();
  await expect(other.getByTestId('form-error')).toContainText('intussen ergens anders gewijzigd');
  await other.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(other.getByTestId('form-error')).toContainText('intussen ergens anders gewijzigd');
  await other.getByRole('button', { name: 'Nieuwste versie laden' }).click();
  await expect(other.getByLabel('Omschrijving', { exact: true })).toHaveValue('Eerste tab');
});

test('a purchase line that changes to a code without VAT drops its VAT amount', async ({ page }) => {
  await signUp(page);
  await page.goto('/inkoop');
  const pdf = Buffer.from(`%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  const vat = page.getByLabel('Btw-bedrag regel 1');
  await vat.fill('21,00');
  const code = page.getByLabel('Btw-code regel 1');
  const none = await code.locator('option', { hasText: /^IGEEN - / }).getAttribute('value');
  await code.selectOption(none!);
  await expect(vat).toBeDisabled();
  await expect(vat).toHaveValue('');
  await page.getByRole('button', { name: 'Opslaan', exact: true }).click();
  await expect(page.getByTestId('form-success')).toHaveText('Concept opgeslagen.');
});

test('bank processing shows names and headings at 768 pixels with the menu open', async ({ page }, info) => {
  await signUp(page);
  await page.goto('/bank');
  const csv = ingCsv('NL61TEST0009999996', [
    { date: `${YEAR}-02-01`, amountCents: -1234567, name: 'Leverancier van kantoorartikelen', iban: 'NL02TEST0000000055', description: 'Factuur papier en toner' },
    { date: `${YEAR}-02-02`, amountCents: 1234567, name: 'Opdrachtgever Noordzijde', iban: 'NL02TEST0000000056', description: 'Betaling advieswerk februari' },
  ]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('2', { timeout: 20_000 });

  for (const width of [768, 1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/bank/verwerken');
    await expect(page.getByTestId('tx-row')).toHaveCount(2);
    if (width > 375) {
      await expect(page.getByTestId('tx-detail')).not.toContainText('Laden');
      // The long name of the selected transaction wraps inside its column.
      const cells = page.getByTestId('tx-row').first().getByRole('gridcell').filter({ visible: true });
      expect(await cells.evaluateAll((all) => all.filter((c) => c.clientWidth > 0 && c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent)), `selected row at ${width}`).toEqual([]);
    }
    await page.screenshot({ path: info.outputPath(`bank-${width}.png`) });
    const other = page.getByTestId('tx-row').nth(1);
    for (const text of ['Opdrachtgever Noordzijde', ...(width === 375 ? [] : ['Betaling advieswerk februari'])]) {
      const element = other.getByText(text).filter({ visible: true }).first();
      expect((await element.boundingBox())!.width, `${text} at ${width}`).toBeGreaterThan(100);
    }
    // No heading is wider than its column, so none runs into the next.
    const overflowing = await page
      .getByTestId('tx-list')
      .locator('th')
      .evaluateAll((cells) =>
        cells
          .filter((c) => c.checkVisibility() && c.clientWidth > 0)
          .filter((c) => [...c.childNodes].some((n) => {
            const range = document.createRange();
            range.selectNodeContents(n);
            const text = range.getBoundingClientRect();
            const cell = c.getBoundingClientRect();
            return text.width > 1 && (text.left < cell.left - 1 || text.right > cell.right + 1);
          }))
          .map((c) => c.textContent),
      );
    expect(overflowing, `headings at ${width}`).toEqual([]);
  }
});

test('an invalid cursor, date or year in the address gives the ordinary page', async ({ page }) => {
  test.setTimeout(180_000);
  const administration = await signUp(page);
  const [account] = await ownerQuery<{ id: string }>(`select id from ledger_accounts where administration_id = $1 and code = '4200'`, [administration]);
  const long = '9'.repeat(30);
  const bad = ['x', long, '-'.repeat(36)];
  const paths = [
    ...['/verkoop', '/inkoop', '/contacten', '/producten', '/memoriaal'].flatMap((p) => [...bad.map((c) => `${p}?cursor=${c}`), `${p}?cursor=x&cursor=y`]),
    `/contacten?q=${'a'.repeat(101)}`,
    '/contacten?q=%00',
    ...['2026-02-31', '0000-01-01', 'gisteren', '99999-01-01'].flatMap((d) => [
      `/rapporten/journaal?van=${d}`,
      `/rapporten/journaal?tot=${d}`,
      `/rapporten/balans?datum=${d}`,
      `/rapporten/openstaande-posten?datum=${d}`,
    ]),
    '/rapporten/journaal?van=2026-03-01&tot=2026-02-01',
    '/rapporten/journaal?q=%00',
    `/rapporten/journaal?q=${'a'.repeat(101)}`,
    `/rapporten/journaal?cursor=${long}`,
    '/rapporten/journaal?rekening=00000000-0000-0000-0000-000000000000',
    `/rapporten/openstaande-posten?cursor=${long}`,
    `/rapporten/grootboekkaart?rekening=${account!.id}&cursor=${long}`,
    '/rapporten/grootboekkaart?rekening=00000000-0000-0000-0000-000000000000',
    `/rapporten/grootboekkaart?rekening=00000000-0000-7000-8000-000000000000`,
    `/rapporten/btw?rubriek=1a&cursor=${long}`,
    ...['abc', '1800', '1999', '3000', '9999', long].flatMap((y) => [
      `/rapporten/btw?jaar=${y}`,
      `/rapporten/kolommenbalans?jaar=${y}`,
      `/rapporten/winst-verlies?jaar=${y}`,
      `/rapporten/grootboekkaart?rekening=${account!.id}&jaar=${y}`,
      `/rapporten/periodes?jaar=${y}`,
    ]),
    // The edges that are accepted.
    ...['2000', '2999'].flatMap((y) => [`/rapporten/btw?jaar=${y}`, `/rapporten/periodes?jaar=${y}`, `/rapporten/winst-verlies?jaar=${y}`]),
    '/rapporten/balans?datum=1900-01-01',
    '/rapporten/balans?datum=9999-12-31',
    '/rapporten/openstaande-posten?datum=9999-12-31',
  ];
  const failed: string[] = [];
  for (const path of paths) {
    const response = await page.request.get(path);
    if (response.status() !== 200) failed.push(`${response.status()} ${path}`);
  }
  expect(failed).toEqual([]);
});
