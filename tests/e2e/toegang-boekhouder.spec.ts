import { expect, test } from './test';
import { ageSessions, expectNoSidewaysScroll, fillInvitation, invite, invitedPerson, joinWithNewPasskey, newOwner, newPerson, shownLink } from './access';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

// "Mensen met toegang", the link of an invitation and "Wie deed wat" (PLAN.md fase 12).

const YEAR = new Date().getFullYear() - 1;

test('a changed contact shows the old and the new value in "Wie deed wat"', async ({ page }) => {
  const { administration } = await newOwner(page);
  await page.goto('/contacten/nieuw');
  await page.getByLabel('Bedrijfsnaam').fill('Bakkerij Voorbeeld');
  await page.getByLabel('Plaats').fill('Utrecht');
  await page.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(page).toHaveURL(/\/contacten$/, { timeout: 20_000 });
  await page.getByRole('link', { name: 'Bakkerij Voorbeeld' }).click();
  await expect(page).toHaveURL(/\/contacten\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  // A click before the page is active sends the form the browser's own way.
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Plaats').fill('Gouda');
  await page.getByRole('button', { name: 'Contact opslaan' }).click();
  await expect(page.getByText('Contact opgeslagen.')).toBeVisible({ timeout: 20_000 });

  await page.goto('/instellingen/activiteit');
  const changed = page.getByTestId('activity-item').filter({ hasText: 'Contact gewijzigd' });
  await expect(changed.getByTestId('activity-change')).toContainText('Contact Bakkerij Voorbeeld');
  await expect(changed.getByTestId('activity-change')).toContainText(/Plaats: Utrecht .*Gouda/);
  await expect(page.getByTestId('activity-item').filter({ hasText: 'Contact aangemaakt' }).getByTestId('activity-change')).toHaveCount(0);

  // Not by the app: two contacts in one go are folded.
  await ownerQuery(`insert into contacts (administration_id, company_name) select id, 'Tweede' from administrations where name = $1`, [administration]);
  await ownerQuery(`update contacts c set city = 'Delft' from administrations a where a.id = c.administration_id and a.name = $1`, [administration]);
  await page.reload();
  const outside = page.getByTestId('activity-item').first();
  await expect(outside).toContainText('Gegevens gewijzigd buiten de app om');
  await outside.getByText('2 gegevens veranderd').click();
  await expect(outside.getByTestId('activity-change').filter({ hasText: 'Contact Tweede' })).toContainText(/Plaats: leeg .*Delft/);
  await expectNoSidewaysScroll(page);
});

test('an owner invites a bookkeeper, who closes a VAT quarter, and sees that they did', async ({ page, browser }) => {
  test.slow();
  const { administration } = await newOwner(page);
  await expect(page.getByTestId('my-role')).toHaveText('Eigenaar');

  await page.goto('/instellingen');
  await page.getByRole('button', { name: 'Mensen met toegang' }).click();
  await expect(page.getByTestId('member-row')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('member-row')).toContainText('jij');
  // The only owner cannot take their own role or access away.
  await expect(page.getByTestId('member-row').getByRole('button', { name: 'Toegang intrekken' })).toBeDisabled();
  await expect(page.getByRole('radio', { name: 'Volledig' })).toBeChecked();
  const person = invitedPerson('Bea Boekhouder');
  await fillInvitation(page, person);
  await expect(page.getByTestId('invite-result')).toContainText('De app verstuurt geen e-mail');
  await expect(page.getByTestId('invite-result')).toContainText(administration);
  const path = await shownLink(page);
  await expect(page.getByTestId('invitation-row')).toContainText(person.email);
  await expect(page.getByTestId('invitation-row')).toContainText('Geldig tot en met');

  // The owner opening the link is somebody else than it is for.
  const owner = await page.context().newPage();
  await owner.goto(path);
  await expect(owner.getByText('Je bent ingelogd als E2E')).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Uitnodiging accepteren' })).toHaveCount(0);
  await owner.close();

  const bookkeeper = await newPerson(browser);
  await bookkeeper.goto(path);
  await expect(bookkeeper.getByRole('heading', { name: 'Uitnodiging' })).toBeVisible();
  await expect(bookkeeper.getByText(administration)).toBeVisible();
  await expect(bookkeeper.getByText('Je rol wordt Volledig.')).toBeVisible();
  await joinWithNewPasskey(bookkeeper, path, administration);
  await expect(bookkeeper.getByTestId('my-role')).toHaveText('Volledig');

  await bookkeeper.goto('/instellingen');
  await expect(bookkeeper.getByTestId('company-facts')).toContainText(administration);
  await expect(bookkeeper.getByRole('button', { name: /opslaan|uploaden/i })).toHaveCount(0);
  await expect(bookkeeper.getByRole('button', { name: 'Mensen met toegang' })).toHaveCount(0);
  await expect(bookkeeper.getByRole('button', { name: 'Grootboekschema' })).toBeVisible();
  await expect(bookkeeper.getByRole('button', { name: 'Boekhouding importeren' })).toBeVisible();
  await bookkeeper.goto('/instellingen/personen');
  await expect(bookkeeper.getByTestId('role-notice')).toBeVisible();
  await expect(bookkeeper.getByTestId('member-row')).toHaveCount(0);

  await bookkeeper.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await bookkeeper.getByTestId('close-quarter-1').click();
  await bookkeeper.getByRole('button', { name: 'Ja, kwartaal afsluiten' }).click();
  await expect(bookkeeper.getByTestId('quarter-status-1')).toHaveText('Btw afgesloten', { timeout: 20_000 });

  await page.goto('/instellingen');
  await page.getByRole('button', { name: 'Wie deed wat' }).click();
  const closed = page.getByTestId('activity-item').filter({ hasText: 'Btw-kwartaal afgesloten' });
  await expect(closed).toContainText(person.name, { timeout: 20_000 });
  await expect(closed).toContainText('in de app');
  await expect(closed).toContainText(`kwartaal 1 van ${YEAR}`);
  await expect(page.getByTestId('activity-item').filter({ hasText: 'Uitnodiging geaccepteerd' })).toContainText(person.name);
  // A period without anything in it
  await page.getByLabel('Tot en met').fill('2020-01-01');
  await page.getByRole('button', { name: 'Tonen' }).click();
  await expect(page.getByText('Geen wijzigingen gevonden.')).toBeVisible({ timeout: 20_000 });

  // The link works once.
  const stranger = await newPerson(browser);
  await stranger.goto(path);
  await expect(stranger.getByRole('heading', { name: 'Uitnodiging ongeldig' })).toBeVisible();
  await expect(stranger.getByRole('button')).not.toContainText(['Passkey aanmaken']);
  await stranger.context().close();
  await bookkeeper.context().close();
});

test('a lower role takes the buttons away, and revoking stops the open page at once', async ({ page, browser }) => {
  test.slow();
  const { administration } = await newOwner(page);
  const person = await invite(page, invitedPerson('Bea Boekhouder'));
  const other = await newPerson(browser);
  await joinWithNewPasskey(other, person.path, administration);
  await other.goto('/contacten');
  await expect(other.getByRole('button', { name: 'Nieuw contact' })).toBeVisible();

  await page.goto('/instellingen/personen');
  const row = page.getByTestId('member-row').filter({ hasText: person.email });
  await row.getByLabel(`Rol van ${person.name}`).selectOption({ label: 'Alleen lezen' });
  await expect(page.getByTestId('confirm-role')).toContainText('van Volledig naar Alleen lezen');
  await page.getByRole('button', { name: 'Ja, rol wijzigen' }).click();
  await expect(page.getByTestId('form-success')).toContainText('Alleen lezen', { timeout: 20_000 });
  await expect(row.getByLabel(`Rol van ${person.name}`)).toHaveValue('viewer');

  await other.reload();
  await expect(other.getByRole('heading', { level: 1, name: 'Contacten' })).toBeVisible({ timeout: 20_000 });
  await expect(other.getByTestId('my-role')).toHaveText('Alleen lezen');
  await expect(other.getByRole('button', { name: 'Nieuw contact' })).toHaveCount(0);
  await other.goto(`/rapporten/periodes?jaar=${YEAR}`);
  await expect(other.getByTestId('quarter-status-1')).toHaveText('Open');
  await expect(other.getByTestId('close-quarter-1')).toHaveCount(0);

  await row.getByRole('button', { name: 'Toegang intrekken' }).click();
  await expect(page.getByTestId('confirm-remove-member')).toContainText('Dat werkt direct');
  await expect(page.getByTestId('confirm-remove-member')).toContainText('gekoppelde apps');
  await page.getByRole('button', { name: 'Ja, toegang intrekken' }).click();
  await expect(page.getByTestId('member-row')).toHaveCount(1, { timeout: 20_000 });

  await other.getByRole('link', { name: 'Contacten' }).first().click();
  await expect(other).toHaveURL(/\/administratie-kiezen/, { timeout: 20_000 });
  await expect(other.getByRole('heading', { name: 'Geen administratie' })).toBeVisible();
  await other.context().close();
});

test('somebody with an administration of their own accepts an invitation and switches between the two', async ({ page, browser }) => {
  test.slow();
  const first = await newOwner(page);
  const second = createUserWithAdministration();
  const other = await (await browser.newContext()).newPage();
  await addVirtualAuthenticator(other);
  await registerAndSignIn(other, second.registrationPath, second.administration);
  const person = await invite(page, { name: 'E2E', email: second.email }, 'Klaarzetten');

  // Signed out: sign in on the link itself, and stay there.
  await other.getByRole('button', { name: /thema en uitloggen/ }).click();
  await other.getByRole('menuitem', { name: /Uitloggen/ }).click();
  await expect(other).toHaveURL(/\/login/, { timeout: 20_000 });
  await other.goto(person.path);
  await expect(other.getByRole('button', { name: 'Passkey aanmaken' })).toHaveCount(0);
  await expect(other.getByText('Vraag de beheerder van deze installatie om een nieuwe registratielink.')).toBeVisible();
  await other.getByRole('button', { name: 'Inloggen met passkey' }).click();
  const accept = other.getByRole('button', { name: 'Uitnodiging accepteren' });
  await expect(accept).toBeVisible({ timeout: 20_000 });
  await expect(other.getByText('op al je andere apparaten uitgelogd')).toBeVisible();
  // A sign-in of a while ago is not enough: confirm with the passkey, on the same link.
  await ageSessions(second.email);
  await accept.click();
  await expect(other.getByText('Bevestig eerst met je passkey')).toBeVisible({ timeout: 20_000 });
  await expect(other).toHaveURL(/\/uitnodiging#token=/);
  await other.getByRole('button', { name: 'Bevestig met je passkey' }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(first.administration, { timeout: 20_000 });
  await expect(other.getByTestId('my-role')).toHaveText('Klaarzetten');

  await other.getByRole('button', { name: /thema en uitloggen/ }).click();
  await other.getByRole('menuitem', { name: 'Administratie wisselen' }).click();
  await other.getByRole('button', { name: second.administration }).click({ timeout: 20_000 });
  await expect(other.getByTestId('administration-name')).toHaveText(second.administration, { timeout: 20_000 });
  await expect(other.getByTestId('my-role')).toHaveText('Eigenaar');

  // The active administration belongs to the session: a page about the other one must not act on this one.
  await other.goto('/instellingen/personen');
  await expect(other.getByTestId('member-row')).toHaveCount(1);
  const tab = await other.context().newPage();
  await tab.goto('/administratie-kiezen');
  await tab.getByRole('button', { name: first.administration }).click();
  await expect(tab.getByTestId('administration-name')).toHaveText(first.administration, { timeout: 20_000 });
  await fillInvitation(other, invitedPerson('Verkeerde plek'));
  await expect(other).toHaveURL(/\/administratie-kiezen\?gewisseld=1/, { timeout: 20_000 });
  await expect(other.getByText('Wat je hier nog niet had opgeslagen, is niet bewaard.')).toBeVisible();
  // The same for every other form.
  await other.getByRole('button', { name: second.administration }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(second.administration, { timeout: 20_000 });
  await other.goto('/instellingen');
  await expect(other.getByLabel('Naam', { exact: true })).toHaveValue(second.administration);
  await tab.goto('/administratie-kiezen');
  await tab.getByRole('button', { name: first.administration }).click();
  await expect(tab.getByTestId('administration-name')).toHaveText(first.administration, { timeout: 20_000 });
  await other.getByRole('button', { name: /opslaan/i }).first().click();
  await expect(other).toHaveURL(/\/administratie-kiezen\?gewisseld=1/, { timeout: 20_000 });
  // Clicking on keeps the menu, so a page of the one must not come under the menu of the other.
  await other.getByRole('button', { name: second.administration }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(second.administration, { timeout: 20_000 });
  await tab.goto('/administratie-kiezen');
  await tab.getByRole('button', { name: first.administration }).click();
  await expect(tab.getByTestId('administration-name')).toHaveText(first.administration, { timeout: 20_000 });
  await other.getByRole('link', { name: 'Contacten' }).first().click();
  await expect(other).toHaveURL(/\/administratie-kiezen\?gewisseld=1/, { timeout: 20_000 });
  expect(await ownerQuery('select 1 from invitations where name like $1', ['Verkeerde plek%'])).toEqual([]);
  await other.context().close();
});

test('going back in an old tab never shows one administration under the menu of another', async ({ page, browser }) => {
  test.slow();
  const first = await newOwner(page);
  const second = createUserWithAdministration();
  const other = await newPerson(browser);
  await registerAndSignIn(other, second.registrationPath, second.administration);
  const person = await invite(page, { name: 'E2E', email: second.email }, 'Alleen lezen');
  await other.goto(person.path);
  await other.getByRole('button', { name: 'Uitnodiging accepteren' }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(first.administration, { timeout: 20_000 });
  await other.goto('/administratie-kiezen');
  await other.getByRole('button', { name: second.administration }).click();
  await expect(other.getByTestId('administration-name')).toHaveText(second.administration, { timeout: 20_000 });
  await other.getByRole('link', { name: 'Instellingen' }).click();
  await expect(other.getByLabel('Naam', { exact: true })).toHaveValue(second.administration, { timeout: 20_000 });
  await other.getByRole('link', { name: 'Bank' }).first().click();
  await expect(other.getByRole('heading', { level: 1, name: 'Bank' })).toBeVisible({ timeout: 20_000 });
  await other.getByRole('link', { name: 'Contacten' }).first().click();
  await expect(other.getByRole('heading', { level: 1, name: 'Contacten' })).toBeVisible({ timeout: 20_000 });
  await other.getByRole('button', { name: 'Nieuw contact' }).click();
  await other.getByLabel('Bedrijfsnaam').fill('Klant van de een');
  await other.getByRole('button', { name: 'Contact aanmaken' }).click();
  await expect(other.getByText('Klant van de een').first()).toBeVisible({ timeout: 20_000 });
  const tab = await other.context().newPage();
  await tab.goto('/administratie-kiezen');
  await tab.getByRole('button', { name: first.administration }).click();
  await expect(tab.getByTestId('administration-name')).toHaveText(first.administration, { timeout: 20_000 });
  for (let n = 0; n < 5; n++) {
    await other.goBack();
    await other.waitForTimeout(1000);
    // Either nothing of an administration, or the menu and the page of the same one.
    if ((await other.getByTestId('administration-name').count()) === 0) continue;
    await expect(other.getByTestId('administration-name')).toHaveText(second.administration);
    if (new URL(other.url()).pathname === '/instellingen') await expect(other.getByLabel('Naam', { exact: true })).toHaveValue(second.administration);
  }
  await other.context().close();
});

test('changing access after a while asks for the passkey and keeps what was filled in; an owner can step down', async ({ page, browser }) => {
  test.slow();
  const { administration, email } = await newOwner(page);
  await page.goto('/instellingen/personen');
  await expect(page.getByTestId('member-row')).toHaveCount(1);
  await ageSessions(email);
  const person = invitedPerson('Piet Partner');
  await fillInvitation(page, person, 'Alleen lezen');
  await expect(page.getByTestId('confirm-identity')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel('Naam', { exact: true })).toHaveValue(person.name);
  await expect(page.getByLabel('E-mailadres')).toHaveValue(person.email);
  await expect(page.getByTestId('invitation-row')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bevestig met je passkey' }).click();
  const path = await shownLink(page);
  await expect(page.getByTestId('invitation-row')).toContainText('Alleen lezen');

  // Revoking: the link stops working, and the shown link goes away.
  await page.getByTestId('invitation-row').getByRole('button', { name: 'Intrekken' }).click();
  await page.getByRole('button', { name: 'Ja, uitnodiging intrekken' }).click();
  await expect(page.getByTestId('invitation-row')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('invite-result')).toHaveCount(0);
  const partner = await newPerson(browser);
  await partner.goto(path);
  await expect(partner.getByRole('heading', { name: 'Uitnodiging ongeldig' })).toBeVisible();

  // A new link, a second owner, and the first one steps down.
  const again = await invite(page, person);
  await joinWithNewPasskey(partner, again.path, administration);
  await page.goto('/instellingen/personen');
  await page.getByLabel(`Rol van ${person.name}`).selectOption({ label: 'Eigenaar' });
  await page.getByRole('button', { name: 'Ja, rol wijzigen' }).click();
  await expect(page.getByTestId('form-success')).toContainText('Eigenaar', { timeout: 20_000 });
  await page.getByTestId('member-row').filter({ hasText: 'jij' }).getByRole('combobox').selectOption({ label: 'Volledig' });
  await expect(page.getByTestId('confirm-role')).toContainText('niet meer beheren');
  await page.getByRole('button', { name: 'Ja, rol wijzigen' }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
  await expect(page.getByTestId('my-role')).toHaveText('Volledig');

  // And the second owner can take the first one away.
  await partner.goto('/instellingen/personen');
  const gone = partner.getByTestId('member-row').filter({ hasText: email });
  await gone.getByRole('button', { name: 'Toegang intrekken' }).click();
  await partner.getByRole('button', { name: 'Ja, toegang intrekken' }).click();
  await expect(partner.getByTestId('member-row')).toHaveCount(1, { timeout: 20_000 });
  await partner.context().close();
});

test('the new screens fit a phone', async ({ page, browser }) => {
  test.slow();
  const { administration } = await newOwner(page);
  const long = { name: 'Administratiekantoor Van der Heijden-Schoonenberg en Partners', email: `een.heel.lang.adres.van.de.boekhouder.${Date.now()}@administratiekantoor-voorbeeld.example.test` };
  await page.setViewportSize({ width: 375, height: 812 });
  const person = await invite(page, long);
  await expectNoSidewaysScroll(page);

  const other = await newPerson(browser);
  await other.setViewportSize({ width: 375, height: 812 });
  await other.goto(person.path);
  await expectNoSidewaysScroll(other);
  await other.getByRole('button', { name: 'Passkey aanmaken' }).click();
  // The menu button is only there once the administration is open.
  await expect(other.getByRole('button', { name: 'Menu openen' })).toBeVisible({ timeout: 30_000 });
  await other.goto('/instellingen');
  await expect(other.getByTestId('company-facts')).toContainText(administration);
  await expectNoSidewaysScroll(other);
  await other.goto('/instellingen/activiteit');
  await expect(other.getByTestId('activity-item').first()).toBeVisible();
  await expectNoSidewaysScroll(other);

  await page.goto('/instellingen/personen');
  await expect(page.getByTestId('member-row')).toHaveCount(2);
  await expectNoSidewaysScroll(page);
  await page.getByTestId('member-row').filter({ hasText: long.name }).getByRole('button', { name: 'Toegang intrekken' }).click();
  await expectNoSidewaysScroll(page);
  await page.goto('/instellingen');
  await expectNoSidewaysScroll(page);
  await other.context().close();
});
