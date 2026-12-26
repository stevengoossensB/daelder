import { randomUUID } from 'node:crypto';
import { type Browser, type Page, expect } from '@playwright/test';
import { addVirtualAuthenticator, createUserWithAdministration, ownerQuery, registerAndSignIn } from './helpers';

export interface Invited {
  name: string;
  email: string;
  /** The path of the link, with the token. */
  path: string;
}

/** A browser of its own with its own virtual authenticator: another person. */
export async function newPerson(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await addVirtualAuthenticator(page);
  return page;
}

/** A new owner of a new administration, signed in. */
export async function newOwner(page: Page) {
  const user = createUserWithAdministration();
  await addVirtualAuthenticator(page);
  await registerAndSignIn(page, user.registrationPath, user.administration);
  return user;
}

export const invitedPerson = (name: string) => {
  const suffix = randomUUID().slice(0, 8);
  return { name: `${name} ${suffix}`, email: `e2e-invited-${suffix}@example.test` };
};

/** Fills in the invite form on /instellingen/personen; the page must already be open. */
export async function fillInvitation(page: Page, person: { name: string; email: string }, role?: string): Promise<void> {
  await page.getByLabel('Naam', { exact: true }).fill(person.name);
  await page.getByLabel('E-mailadres').fill(person.email);
  if (role) await page.getByRole('radio', { name: role }).check();
  await page.getByRole('button', { name: 'Uitnodigen', exact: true }).click();
}

/** The link as the owner sees it, once. */
export async function shownLink(page: Page): Promise<string> {
  const url = new URL(await page.getByLabel('Uitnodigingslink').inputValue({ timeout: 20_000 }));
  return url.pathname + url.search;
}

export async function invite(owner: Page, person: { name: string; email: string }, role?: string): Promise<Invited> {
  await owner.goto('/instellingen/personen');
  await fillInvitation(owner, person, role);
  return { ...person, path: await shownLink(owner) };
}

/** Somebody without an account opens the link and ends up signed in, in the administration. */
export async function joinWithNewPasskey(page: Page, path: string, administration: string): Promise<void> {
  await page.goto(path);
  await page.getByRole('button', { name: 'Passkey aanmaken' }).click();
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 30_000 });
}

/** Makes the sign-in of this user older than the time within which access may be changed. */
export async function ageSessions(email: string): Promise<void> {
  await ownerQuery("update auth.sessions set created_at = created_at - interval '1 hour' where user_id = (select id from auth.users where email = $1)", [email]);
}

export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}
