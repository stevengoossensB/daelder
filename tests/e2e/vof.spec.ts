import { randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { invite, invitedPerson, joinWithNewPasskey, newPerson } from './access';
import { addVirtualAuthenticator, createUserWithAdministration, registerAndSignIn } from './helpers';
import { bookDirect, fillPartner, finishSetup, importAndProcess, selectTransaction, startSetup } from './partnership';

// The vof and maatschap (phase 14), from the first setup to closing the year. Invented data.

const YEAR = new Date().getFullYear() - 1;

const pdf = () =>
  Buffer.from(
    `%PDF-1.4\n% e2e ${randomUUID()}\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R /Size 4 >>\n%%EOF\n`,
    'latin1',
  );

/** The row of a partner (or the totals) in the report. */
const capitalRow = (page: Page, name: string) => page.getByTestId('partner-capital').getByRole('row').filter({ hasText: name });

test('a vof with two partners, from the first setup to an adjusted division of the result', async ({ page }) => {
  // Many screens, which the dev server may still have to compile.
  test.setTimeout(300_000);
  const { administration } = await startSetup(page);

  // Step 1 says beforehand what is not possible.
  const limits = page.getByTestId('partnership-limits');
  await expect(limits).toHaveCount(0);
  await page.getByRole('radio', { name: 'Vof of maatschap' }).check();
  await expect(limits).toContainText('commanditaire vennootschap');
  await expect(limits).toContainText('tijdens het jaar');
  await expect(limits).toContainText('inkomstenbelasting per vennoot');
  await expect(limits).toContainText('arbeidsbeloning of rente');
  await page.getByRole('button', { name: 'Verder' }).click();

  // Step 2: two rows at 50/50; errors stop before step 3.
  await expect(page.getByTestId('partner-row')).toHaveCount(2);
  await expect(page.getByLabel('Aandeel vennoot 1 (%)')).toHaveValue('50');
  await expect(page.getByRole('button', { name: 'Vennoot 1 verwijderen' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(page.getByTestId('form-error')).toContainText('Vul van elke vennoot de naam in.');
  await fillPartner(page, 1, 'Anna Test', '60');
  await fillPartner(page, 2, 'Bram Test', '30');
  await expect(page.getByTestId('partner-total')).toContainText('Samen 90%');
  await page.getByRole('button', { name: 'Verder' }).click();
  await expect(page.getByTestId('form-error')).toContainText('dat moet precies 100% zijn');
  await page.getByLabel('Aandeel vennoot 2 (%)').fill('0');
  await expect(page.getByTestId('partner-zero-hint')).toContainText('niet blijvend van alle winst uitsluiten');
  await page.getByLabel('Aandeel vennoot 2 (%)').fill('40');
  await expect(page.getByTestId('partner-total')).toHaveText('Samen 100%.');
  await expect(page.getByTestId('partner-zero-hint')).toHaveCount(0);
  await expect(page.getByText('Stap 2 van 3')).toBeVisible();
  await finishSetup(page, `${YEAR}-01-01`, administration);

  // A rule for a partner
  await page.goto('/bank/regels');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Naam', { exact: true }).fill('Boodschappen Bram');
  await page.getByLabel('Waarde', { exact: true }).fill('Supermarkt');
  await page.getByLabel('Actie', { exact: true }).selectOption('private');
  await expect(page.getByLabel('Grootboekrekening')).toHaveCount(0);
  await page.getByLabel('Vennoot', { exact: true }).selectOption({ label: 'Bram Test' });
  await page.getByRole('button', { name: 'Regel toevoegen' }).click();
  await expect(page.getByTestId('rule-row')).toContainText('Privé van Bram Test');

  await importAndProcess(page, [
    { date: `${YEAR}-01-05`, amountCents: 500000, name: 'Inleg A', description: 'Storting' },
    { date: `${YEAR}-01-06`, amountCents: 300000, name: 'Inleg B', description: 'Storting' },
    { date: `${YEAR}-02-01`, amountCents: 1000000, name: 'Opdrachtgever', description: 'Advies' },
    { date: `${YEAR}-03-01`, amountCents: -15000, name: 'Opname A', description: 'Opname' },
    { date: `${YEAR}-04-01`, amountCents: -5000, name: 'Supermarkt', description: 'Boodschappen' },
  ]);

  // P asks which partner; Escape cancels and other shortcuts do nothing meanwhile.
  await selectTransaction(page, 'Inleg A');
  const choice = page.getByTestId('partner-choice');
  await page.keyboard.press('p');
  await expect(choice).toBeVisible();
  await expect(choice).toBeFocused();
  await expect(choice.getByRole('button', { name: '1 Anna Test' })).toBeVisible();
  await expect(choice.getByRole('button', { name: '2 Bram Test' })).toBeVisible();
  await page.keyboard.press('d');
  await page.keyboard.press('j');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('direct-form')).toHaveCount(0);
  await expect(page.getByTestId('tx-counterparty')).toHaveText('Inleg A');
  await expect(page.getByTestId('tx-row')).toHaveCount(5);
  await page.keyboard.press('Escape');
  await expect(choice).toHaveCount(0);
  await page.keyboard.press('p');
  await page.keyboard.press('1');
  await expect(page.getByTestId('tx-row')).toHaveCount(4);

  // With the mouse
  await selectTransaction(page, 'Inleg B');
  await page.getByRole('button', { name: 'Privé P' }).click();
  await choice.getByRole('button', { name: '2 Bram Test' }).click();
  await expect(page.getByTestId('tx-row')).toHaveCount(3);

  await selectTransaction(page, 'Opdrachtgever');
  await bookDirect(page, 'Omzet', 2, { withVat: true });
  await selectTransaction(page, 'Opname A');
  await page.keyboard.press('p');
  await page.keyboard.press('1');
  await expect(page.getByTestId('tx-row')).toHaveCount(1);

  // The proposal of the rule names the partner.
  await selectTransaction(page, 'Supermarkt');
  await expect(page.getByTestId('rule-proposal')).toContainText('privé van Bram Test');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.');

  // A receipt that Bram paid himself
  await page.goto('/inkoop');
  await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: pdf() });
  await expect(page.getByTestId('extraction-succeeded')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Factuurdatum').fill(`${YEAR}-05-02`);
  await page.getByLabel('Vervaldatum').fill(`${YEAR}-05-16`);
  await page.getByLabel('Kostenrekening regel 1').selectOption({ label: '4220 Hosting en domeinen' });
  await page.getByRole('button', { name: 'Boeken' }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('EUR 121,00', { timeout: 20_000 });
  await page.getByRole('button', { name: 'Privé betaald', exact: true }).click();
  const paidBy = page.getByTestId('private-partner-form');
  await expect(paidBy.getByRole('button', { name: 'Vastleggen' })).toBeDisabled();
  await paidBy.getByLabel('Privé betaald door').selectOption({ label: 'Bram Test' });
  await paidBy.getByRole('button', { name: 'Vastleggen' }).click();
  await expect(page.getByTestId('open-amount')).toHaveText('Betaald', { timeout: 20_000 });

  // The accounts of a partner stay as they are.
  await page.goto('/instellingen/grootboekschema');
  const capitalAccount = page.getByTestId('ledger-account').filter({ hasText: 'Kapitaal Anna Test' });
  await expect(capitalAccount).toBeVisible();
  await expect(capitalAccount.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('ledger-account').filter({ hasText: 'Bankkosten' }).getByRole('button')).not.toHaveCount(0);

  // The report before closing: nothing divided yet
  await page.goto('/rapporten');
  await page.getByTestId('report-cards').getByRole('link', { name: /Kapitaal per vennoot/ }).click();
  await expect(page).toHaveURL(/\/rapporten\/vennoten$/, { timeout: 20_000 });
  await page.goto(`/rapporten/vennoten?jaar=${YEAR}`);
  await expect(page.getByTestId('tax-profit-hint')).toContainText('inkomstenbelasting kan anders zijn');
  await expect(page.getByTestId('undivided-total')).toHaveText('EUR 9.900,00');
  await expect(page.getByTestId('undivided-result')).toContainText('EUR 5.940,00');
  await expect(page.getByTestId('undivided-result')).toContainText('EUR 3.960,00');
  await expect(page.getByTestId('other-equity')).toHaveCount(0);

  // Closing: the quarters first
  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  for (const quarter of [1, 2, 3, 4]) {
    await page.getByTestId(`close-quarter-${quarter}`).click();
    await page.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
    await expect(page.getByTestId(`quarter-status-${quarter}`)).toHaveText('Btw afgesloten', { timeout: 20_000 });
  }
  await page.getByTestId('close-year').click();
  await expect(page.getByTestId('division-result')).toContainText('EUR 9.900,00');
  const anna = page.getByLabel('Bedrag voor Anna Test');
  const bram = page.getByLabel('Bedrag voor Bram Test');
  await expect(anna).toHaveValue('5.940,00');
  await expect(bram).toHaveValue('3.960,00');
  const confirm = page.getByRole('button', { name: 'Ja, jaar afsluiten' });
  await expect(confirm).toBeEnabled();
  // An agreed reward for Bram: 1.000,00 goes from Anna to Bram.
  await bram.fill('4.960,00');
  await expect(page.getByTestId('division-difference')).toHaveText('Nog te verdelen: EUR -1.000,00');
  await expect(confirm).toBeDisabled();
  await anna.fill('veel');
  await expect(page.getByTestId('division-difference')).toContainText('geldig bedrag');
  await anna.fill('4.940,00');
  await expect(page.getByTestId('division-difference')).toHaveText('Nog te verdelen: EUR 0,00');
  await confirm.click();
  await expect(page.getByTestId('year-status')).toContainText('Jaar afgesloten', { timeout: 20_000 });
  const recorded = page.getByTestId('year-distribution');
  await expect(recorded).toContainText('Anna Test (60%)');
  await expect(recorded).toContainText('EUR 4.940,00');
  await expect(recorded).toContainText('EUR 4.960,00');

  await page.goto(`/rapporten/vennoten?jaar=${YEAR}`);
  await expect(capitalRow(page, 'Anna Test').getByTestId('depositsCents')).toHaveText('EUR 5.000,00');
  await expect(capitalRow(page, 'Anna Test').getByTestId('withdrawalsCents')).toHaveText('EUR -150,00');
  await expect(capitalRow(page, 'Anna Test').getByTestId('profitShareCents')).toHaveText('EUR 4.940,00');
  await expect(capitalRow(page, 'Anna Test').getByTestId('closingCents')).toHaveText('EUR 9.790,00');
  await expect(capitalRow(page, 'Bram Test').getByTestId('depositsCents')).toHaveText('EUR 3.121,00');
  await expect(capitalRow(page, 'Bram Test').getByTestId('closingCents')).toHaveText('EUR 8.031,00');
  await expect(page.getByTestId('total-closingCents')).toHaveText('EUR 17.821,00');
  await expect(page.getByTestId('undivided-result')).toHaveCount(0);
});

test('a vof with three partners: the owner changes them, somebody with role Volledig divides a loss', async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { administration } = await startSetup(page);
  await page.getByRole('radio', { name: 'Vof of maatschap' }).check();
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await page.getByRole('button', { name: 'Verder' }).click();
  await page.getByRole('button', { name: 'Vennoot toevoegen' }).click();
  await expect(page.getByTestId('partner-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Vennoot 3 verwijderen' }).click();
  await expect(page.getByTestId('partner-row')).toHaveCount(2);
  for (let i = 0; i < 7; i++) await page.getByRole('button', { name: 'Vennoot toevoegen' }).click();
  await expect(page.getByTestId('partner-row')).toHaveCount(9);
  await expect(page.getByRole('button', { name: 'Vennoot toevoegen' })).toHaveCount(0);
  for (let n = 9; n > 3; n--) await page.getByRole('button', { name: `Vennoot ${n} verwijderen` }).click();
  await fillPartner(page, 1, 'Carla Proef');
  await fillPartner(page, 2, 'Dirk Proef');
  await fillPartner(page, 3, 'Els Proef');
  await page.getByRole('button', { name: 'Gelijk verdelen' }).click();
  await expect(page.getByLabel('Aandeel vennoot 1 (%)')).toHaveValue('33,3334');
  await expect(page.getByLabel('Aandeel vennoot 3 (%)')).toHaveValue('33,3333');
  await expect(page.getByTestId('partner-total')).toHaveText('Samen 100%.');
  await finishSetup(page, `${YEAR}-01-01`, administration);

  // The owner changes names and percentages and adds a partner; a saved partner cannot be removed.
  await page.goto('/instellingen');
  await page.waitForLoadState('networkidle');
  const form = page.getByTestId('partners-form');
  await expect(form.getByTestId('partner-row')).toHaveCount(3);
  await expect(form.getByRole('button', { name: /verwijderen/i })).toHaveCount(0);
  await form.getByRole('button', { name: 'Vennoot toevoegen' }).click();
  await expect(form.getByRole('button', { name: 'Vennoot 4 verwijderen' })).toBeVisible();
  await fillPartner(page, 1, 'Carla de Proef', '50');
  await fillPartner(page, 2, 'Dirk Proef', '30');
  await fillPartner(page, 3, 'Els Proef', '10');
  await fillPartner(page, 4, 'Finn Proef', '0');
  await form.getByRole('button', { name: 'Vennoten opslaan' }).click();
  await expect(form.getByTestId('form-error')).toContainText('dat moet precies 100% zijn');
  await page.getByLabel('Aandeel vennoot 3 (%)').fill('20');
  await form.getByRole('button', { name: 'Vennoten opslaan' }).click();
  await expect(form.getByTestId('form-success')).toHaveText('Vennoten opgeslagen.', { timeout: 20_000 });
  await expect(form.getByRole('button', { name: /verwijderen/i })).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('Naam vennoot 1')).toHaveValue('Carla de Proef');
  await expect(page.getByLabel('Aandeel vennoot 4 (%)')).toHaveValue('0');

  // A loss of 1.000,01
  await importAndProcess(page, [
    { date: `${YEAR}-02-01`, amountCents: 100000, name: 'Klant', description: 'Opdracht' },
    { date: `${YEAR}-03-01`, amountCents: -200001, name: 'Uitbesteed', description: 'Werk' },
    { date: `${YEAR}-04-01`, amountCents: -7000, name: 'Opname C', description: 'Opname' },
  ]);
  await selectTransaction(page, 'Klant');
  await bookDirect(page, 'Omzet', 2);
  await selectTransaction(page, 'Uitbesteed');
  await bookDirect(page, '4700', 1);
  await selectTransaction(page, 'Opname C');
  await page.keyboard.press('p');
  await page.keyboard.press('3');
  await expect(page.getByTestId('tx-empty')).toHaveText('Alles is verwerkt.');

  // Role Volledig reads the partners, and can still divide the result when closing.
  const person = await invite(page, invitedPerson('Bea Boekhouder'));
  const other = await newPerson(browser);
  await joinWithNewPasskey(other, person.path, administration);
  await other.goto('/instellingen');
  await expect(other.getByTestId('partner-facts')).toContainText('Carla de Proef');
  await expect(other.getByTestId('partner-facts')).toContainText('50%');
  await expect(other.getByTestId('partners-form')).toHaveCount(0);
  await expect(other.getByRole('button', { name: /Vennoot|Gelijk verdelen/ })).toHaveCount(0);

  await other.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await other.getByTestId('close-year').click();
  await expect(other.getByTestId('division-result')).toContainText('EUR -1.000,01');
  await expect(other.getByTestId('division-result')).toContainText('(verlies)');
  await expect(other.getByTestId('division-row')).toHaveCount(4);
  await expect(other.getByLabel('Bedrag voor Carla de Proef')).toHaveValue('-500,01');
  await expect(other.getByLabel('Bedrag voor Dirk Proef')).toHaveValue('-300,00');
  await expect(other.getByLabel('Bedrag voor Els Proef')).toHaveValue('-200,00');
  await expect(other.getByLabel('Bedrag voor Finn Proef')).toHaveValue('0,00');
  // Els carries the whole loss.
  await other.getByLabel('Bedrag voor Carla de Proef').fill('0');
  await other.getByLabel('Bedrag voor Dirk Proef').fill('0');
  await other.getByLabel('Bedrag voor Els Proef').fill('-1.000,01');
  await other.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(other.getByTestId('year-distribution')).toContainText('EUR -1.000,01', { timeout: 20_000 });

  await other.goto(`/rapporten/vennoten?jaar=${YEAR}`);
  await expect(capitalRow(other, 'Els Proef').getByTestId('withdrawalsCents')).toHaveText('EUR -70,00');
  await expect(capitalRow(other, 'Els Proef').getByTestId('closingCents')).toHaveText('EUR -1.070,01');
  await other.context().close();
});

test('a maatschap without VAT returns, from the first setup to closing the year', async ({ page }) => {
  test.setTimeout(180_000);
  const { administration } = await startSetup(page);
  await page.getByRole('radio', { name: 'Vof of maatschap' }).check();
  await page.getByRole('radio', { name: 'Nee', exact: true }).check();
  await page.getByRole('button', { name: 'Verder' }).click();
  await fillPartner(page, 1, 'Fien Maat');
  await fillPartner(page, 2, 'Gijs Maat');
  await finishSetup(page, `${YEAR}-01-01`, administration);

  await importAndProcess(page, [
    { date: `${YEAR}-01-02`, amountCents: 100000, name: 'Inleg', description: 'Storting' },
    { date: `${YEAR}-06-01`, amountCents: 30001, name: 'Patiënt', description: 'Behandeling' },
  ]);
  await selectTransaction(page, 'Inleg');
  await page.keyboard.press('p');
  await page.keyboard.press('2');
  await expect(page.getByTestId('tx-row')).toHaveCount(1);
  await selectTransaction(page, 'Patiënt');
  await bookDirect(page, 'Omzet', 0);

  await page.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(page.getByTestId('period-quarters')).toHaveCount(0);
  await page.getByTestId('close-year').click();
  await expect(page.getByLabel('Bedrag voor Fien Maat')).toHaveValue('150,01');
  await expect(page.getByLabel('Bedrag voor Gijs Maat')).toHaveValue('150,00');
  await page.getByRole('button', { name: 'Ja, jaar afsluiten' }).click();
  await expect(page.getByTestId('year-distribution')).toContainText('EUR 150,01', { timeout: 20_000 });

  await page.goto(`/rapporten/vennoten?jaar=${YEAR}`);
  await expect(capitalRow(page, 'Gijs Maat').getByTestId('closingCents')).toHaveText('EUR 1.150,00');
  await expect(page.getByTestId('total-closingCents')).toHaveText('EUR 1.300,01');
});

test('an eenmanszaak has no partners anywhere', async ({ page }) => {
  const { administration, registrationPath } = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, registrationPath, administration);

  const response = await page.goto(`/rapporten/vennoten?jaar=${YEAR}`);
  expect(response?.status()).toBe(404);
  await page.goto('/rapporten');
  await expect(page.getByTestId('report-cards')).toBeVisible();
  await expect(page.getByRole('link', { name: /Kapitaal per vennoot/ })).toHaveCount(0);
  await page.goto('/instellingen');
  await expect(page.getByLabel('Naam', { exact: true })).toBeVisible();
  await expect(page.getByTestId('partners-form')).toHaveCount(0);
  await expect(page.getByTestId('partner-facts')).toHaveCount(0);
});
