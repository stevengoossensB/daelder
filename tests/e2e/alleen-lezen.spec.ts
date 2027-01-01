import { randomUUID } from 'node:crypto';
import { expect, test } from './test';
import { ingCsv } from '../helpers/bank';
import { expectNoSidewaysScroll, invite, invitedPerson, joinWithNewPasskey, newOwner, newPerson } from './access';
import { bookInvoice, draftInvoice, prepareInvoicing } from './bookkeeping';
import { ownerQuery } from './helpers';

// A whole administration on read-only (SPEC.md point 14): the bar above every page, and no buttons that would be refused.

const YEAR = new Date().getFullYear();

/** Everything that may still be pressed: the menu, looking around, exporting, taking access away and the own account. */
const HARMLESS = [
  /^Menu/, /thema en uitloggen/, /^Terug/, /^Tonen$/, /[Dd]ownload/, /^Exporteer|^Export|^Maak/, /^Bekijk/, /^Vorige|^Volgende|^Oudere|^Nieuwere/, /^Filter/, /^Zoeken/,
  /[Pp]df$|^Pdf bekijken$|als zip$|\(zip\)$/, /^Boekingsregels$/, /^Herinneringen$/, /^Betalen$/, /^Transacties bekijken/, /^Naar Bank$/, /^Hoe download ik dit\?$/, /^Herinnering: (elke maand|elk kwartaal|uit)$/, /^(Onverwerkt|Verwerkt)$/,
  /^Mensen met toegang$/, /^Wie deed wat$/, /^Grootboekschema$/, /^Btw-codes$/, /^Toon gearchiveerde codes$/, /intrekken$/i, /^Intrekken$/, /[Pp]asskey/, /[Uu]itloggen/, /^Ontkoppelen/, /Next\.js/,
];

test('a read-only administration can be read and exported, and nothing else', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { administration } = await newOwner(page);
  await prepareInvoicing(page);
  const invoice = await bookInvoice(page, `${YEAR}-02-01`);
  const draft = await draftInvoice(page, `${YEAR}-02-02`);
  await page.goto('/bank');
  const csv = ingCsv('NL61TEST0009999999', [{ date: `${YEAR}-03-01`, amountCents: -1500, name: 'Winkel', iban: 'NL91TEST0000000099', description: 'Aankoop' }]);
  await page.getByTestId('import-input').setInputFiles({ name: 'ing.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByTestId('count-new')).toHaveText('1', { timeout: 20_000 });
  const person = await invite(page, invitedPerson('Bea Boekhouder'));
  const late = await invite(page, invitedPerson('Late Lezer'));
  const other = await newPerson(browser);
  await joinWithNewPasskey(other, person.path, administration);
  const [{ id } = { id: '' }] = await ownerQuery<{ id: string }>('select id from administrations where name = $1', [administration]);
  const [document] = await ownerQuery<{ id: string }>(
    `insert into purchase_documents (administration_id, status) values ($1, 'draft') returning id`, [id],
  );
  const [contact] = await ownerQuery<{ id: string }>('select id from contacts where administration_id = $1', [id]);

  await page.goto('/contacten');
  await expect(page.getByTestId('read-only-banner')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nieuw contact' })).toBeVisible();
  await ownerQuery('insert into read_only_administrations (administration_id) values ($1)', [id]);

  // A page that was still open: the service refuses, and says why.
  await other.goto('/contacten/nieuw');
  await expect(other.getByTestId('role-notice')).toContainText('staat op alleen-lezen');

  const pages = [
    '/', '/bank', '/bank/verwerken', '/bank/regels', '/bank/bijwerken', '/inkoop', '/inkoop/betalen', `/inkoop/${document!.id}`, '/verkoop', `/verkoop/${invoice}`, `/verkoop/${draft}`, '/verkoop/nieuw', '/memoriaal', '/memoriaal/nieuw',
    '/contacten', `/contacten/${contact!.id}`, '/contacten/nieuw', '/producten', '/producten/nieuw', '/rapporten', `/rapporten/periodes?jaar=${YEAR - 1}`, '/rapporten/export', '/rapporten/budget', '/rapporten/kasprognose',
    '/instellingen', '/instellingen/personen', '/instellingen/activiteit', '/instellingen/grootboekschema', '/instellingen/btw-codes', '/instellingen/import', '/toegang',
  ];
  const leftovers: string[] = [];
  for (const path of pages) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByTestId('read-only-banner'), path).toContainText('Alleen-lezen sinds');
    for (const button of await page.locator('button:visible:enabled, [role="button"]:visible').all()) {
      const name = ((await button.getAttribute('aria-label')) ?? (await button.innerText())).trim();
      if (!HARMLESS.some((h) => h.test(name))) leftovers.push(`${path}: ${name}`);
    }
    for (const input of await page.locator('input[type="file"]:enabled').all()) leftovers.push(`${path}: file ${await input.getAttribute('name')}`);
  }
  expect(leftovers).toEqual([]);

  const banner = page.getByTestId('read-only-banner');
  await expect(banner.getByRole('link', { name: 'Weer kunnen boeken' })).toHaveAttribute('href', 'https://verder.example/');
  await banner.getByRole('link', { name: 'exporteren' }).click();
  await expect(page).toHaveURL(/\/rapporten\/export$/);

  // The invoice still opens as a PDF, and is kept the first time.
  for (const which of [invoice, draft]) {
    const pdf = await page.request.get(`/verkoop/${which}/pdf`);
    expect([pdf.status(), pdf.headers()['content-type']]).toEqual([200, expect.stringContaining('application/pdf')]);
  }

  // Taking access away still works; a role cannot change and nobody can be invited or come in.
  await page.goto('/instellingen/personen');
  await expect(page.getByRole('heading', { name: 'Iemand uitnodigen' })).toHaveCount(0);
  await expect(page.getByLabel(`Rol van ${person.name}`)).toHaveCount(0);
  const stranger = await newPerson(browser);
  await stranger.goto(late.path);
  await expect(stranger.getByRole('heading', { name: 'Uitnodiging ongeldig' })).toBeVisible();
  await stranger.context().close();
  await page.getByTestId('invitation-row').getByRole('button', { name: 'Intrekken' }).click();
  await page.getByRole('button', { name: 'Ja, uitnodiging intrekken' }).click();
  await expect(page.getByTestId('invitation-row')).toHaveCount(0, { timeout: 20_000 });
  const row = page.getByTestId('member-row').filter({ hasText: person.email });
  await row.getByRole('button', { name: 'Toegang intrekken' }).click();
  await page.getByRole('button', { name: 'Ja, toegang intrekken' }).click();
  await expect(page.getByTestId('member-row')).toHaveCount(1, { timeout: 20_000 });
  await other.context().close();

  await page.setViewportSize({ width: 320, height: 700 });
  for (const path of ['/', '/instellingen/personen', `/verkoop/${draft}`]) {
    await page.goto(path);
    await expect(page.getByTestId('read-only-banner')).toBeVisible();
    await expectNoSidewaysScroll(page);
  }

  // Back to normal: everything is there again.
  await ownerQuery('delete from read_only_administrations where administration_id = $1', [id]);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/contacten');
  await expect(page.getByTestId('read-only-banner')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Nieuw contact' })).toBeVisible();
});

test('a form that was open while the administration became read-only says why it is refused', async ({ page }) => {
  test.setTimeout(90_000);
  const { administration } = await newOwner(page);
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill(`Klant ${randomUUID().slice(0, 8)}`);
  await ownerQuery('insert into read_only_administrations (administration_id) select id from administrations where name = $1', [administration]);
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page.getByText('Deze administratie staat op alleen-lezen.').first()).toBeVisible({ timeout: 20_000 });
  expect(await ownerQuery('select 1 from contacts c join administrations a on a.id = c.administration_id where a.name = $1', [administration])).toHaveLength(0);
});
