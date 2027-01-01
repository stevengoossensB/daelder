import { readFile } from 'node:fs/promises';
import { type Page, expect, test } from './test';
import { extractText } from 'unpdf';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';

// What bv.spec.ts leaves out (phase 11): the yearly PDF, a stale draft of the appropriation, a result that
// can only be appropriated through a later year, and no such page for an eenmanszaak. Invented data.

// Two closed years, and the current year to take the decision in.
const YEAR = new Date().getFullYear() - 2;
const NEXT = YEAR + 1;

/** Makes a final memoriaal entry: `debit` and `credit` are account codes. */
async function postEntry(page: Page, date: string, debit: string, credit: string, amount: string): Promise<void> {
  await page.goto('/memoriaal/nieuw');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Datum').first().fill(date);
  await page.getByLabel('Omschrijving', { exact: true }).fill(`${debit} aan ${credit}`);
  for (const [n, code] of [[1, debit], [2, credit]] as const) {
    const account = page.getByLabel(`Rekening regel ${n}`);
    await account.selectOption((await account.locator('option', { hasText: new RegExp(`^${code} `) }).getAttribute('value'))!);
  }
  await page.getByLabel('Debet regel 1').fill(amount);
  await page.getByLabel('Credit regel 2').fill(amount);
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });
}

async function closeYear(page: Page, year: number): Promise<void> {
  await page.goto(`/rapporten/periodes?jaar=${year}`);
  await page.getByTestId('close-year').click();
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });
}

test('a bv: the yearly pdf, a stale draft and appropriating through a later year', async ({ page }) => {
  // Many screens, which the dev server may still have to compile.
  test.setTimeout(240_000);
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: /passkey|inloggen/i }).click();
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.getByRole('radio', { name: 'Bv' }).check();
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill(`${YEAR}-01-01`);
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });

  // Turnover of 5.000,00 and 190,00 corporate income tax
  await postEntry(page, `${YEAR}-04-01`, '1000', '8000', '5000,00');
  await postEntry(page, `${YEAR}-12-31`, '9000', '1700', '190,00');
  await closeYear(page, YEAR);

  // The yearly pdf of the closed year
  await page.goto('/rapporten/export');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Jaar').selectOption(String(YEAR));
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Jaaroverzicht als pdf' }).click()]);
  expect(download.suggestedFilename()).toBe(`daelder-jaaroverzicht-${YEAR}.pdf`);
  const bytes = await readFile(await download.path());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  const text = (await extractText(new Uint8Array(bytes), { mergePages: true })).text.replace(/\s+/g, ' ');
  expect(text).toContain('Resultaat voor belasting EUR 5.000,00');
  expect(text).toContain('Vennootschapsbelasting EUR 190,00');
  expect(text).toContain('Resultaat na belasting EUR 4.810,00');
  expect(text).toContain('Deze balans is van voor de resultaatbestemming.');

  // A draft of the appropriation, without a warning as long as the books stay the same
  await page.goto(`/rapporten/resultaatbestemming?jaar=${YEAR}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('appropriation-form')).toContainText('Tot die tijd is het dividend nog geen schuld.');
  await page.getByRole('button', { name: 'Concept maken' }).click();
  await expect(page.getByTestId('appropriation-created')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Concept controleren' }).click();
  await expect(page.getByTestId('entry-line')).toHaveCount(2, { timeout: 20_000 });
  const draftUrl = page.url();
  await expect(page.getByTestId('entry-warnings')).toHaveCount(0);

  // 10,00 more on Onverdeeld resultaat: the page points to the draft, and the draft warns.
  await postEntry(page, `${NEXT}-03-01`, '0650', '0660', '10,00');
  await page.goto(`/rapporten/resultaatbestemming?jaar=${YEAR}`);
  await expect(page.getByTestId('appropriation-result')).toHaveText('EUR 4.820,00');
  await expect(page.getByTestId('appropriation-form')).toHaveCount(0);
  await page.getByTestId('appropriation-draft').getByRole('link', { name: 'Naar het concept' }).click();
  await expect(page).toHaveURL(draftUrl, { timeout: 20_000 });
  await expect(page.getByTestId('entry-warnings')).toContainText('Door deze boeking wordt het saldo van Onverdeeld resultaat EUR 10,00');

  // Close the next year, then make the old draft final: 10,00 of the first year is left.
  await postEntry(page, `${NEXT}-04-01`, '1000', '8000', '300,00');
  await closeYear(page, NEXT);
  // With the 10,00 there is more on the account than the two results together, so the dashboard names no year (B249).
  await page.goto('/');
  await expect(page.getByTestId('company-notices')).toContainText('Daelder kan daarom niet zien van welk jaar er nog een resultaat moet worden bestemd');
  await page.goto(draftUrl);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Definitief maken' }).click();
  await expect(page.getByTestId('entry-posted')).toBeVisible({ timeout: 20_000 });

  // The oldest result is taken first, so the notice is still about the first year.
  await page.goto('/');
  await expect(page.getByTestId('company-notices')).toContainText(`Het resultaat van ${YEAR} is nog niet bestemd. Dat van ${NEXT} ook niet. De termijnen voor de jaarrekening van ${YEAR} zijn voorbij.`);
  await expect(page.getByTestId('company-notices')).toContainText(`31 december ${NEXT}`);

  // What is left of the first year goes through the next one: no form, only a link.
  await page.goto(`/rapporten/resultaatbestemming?jaar=${YEAR}`);
  const withYear = page.getByTestId('appropriation-with-year');
  await expect(withYear).toContainText('niet meer apart te bestemmen');
  await expect(page.getByTestId('appropriation-form')).toHaveCount(0);
  await expect(page.getByTestId('appropriation-result')).toHaveCount(0);
  await withYear.getByRole('link', { name: `Bestem wat er nog staat via boekjaar ${NEXT}` }).click();
  await expect(page).toHaveURL(new RegExp(`/rapporten/resultaatbestemming\\?jaar=${NEXT}$`), { timeout: 20_000 });
  await expect(page.getByTestId('appropriation-result')).toHaveText('EUR 310,00');
  await expect(page.getByTestId('appropriation-form')).toBeVisible();
});

test('an eenmanszaak has no page to appropriate a result', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  const response = await page.goto(`/rapporten/resultaatbestemming?jaar=${NEXT}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('appropriation-form')).toHaveCount(0);
  await expect(page.getByTestId('appropriation-not-closed')).toHaveCount(0);
});
