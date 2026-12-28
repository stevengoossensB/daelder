import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { type Page, expect } from '@playwright/test';
import { E2E_MAIL_DIR } from '../../../playwright.config';
import { type SentMail, codeIn, linkIn } from '../../helpers/mail';
import { finishOnboarding } from '../helpers';

export { ownerQuery } from '../helpers';
export const PASSWORD = 'paard-gitaar-wolk';
export const OTHER_PASSWORD = 'zeventien blauwe emmers';
export const CODE_SUBJECT = /Je code/;

export const address = (prefix = 'e2e-mail') => `${prefix}-${randomUUID().slice(0, 8)}@example.test`;

export async function mails(to: string, subject: RegExp): Promise<SentMail[]> {
  const names = await readdir(E2E_MAIL_DIR).catch(() => []);
  const all: (SentMail | null)[] = await Promise.all(
    names.sort().map(async (name) => {
      try {
        return JSON.parse(await readFile(path.join(E2E_MAIL_DIR, name), 'utf8')) as SentMail;
      } catch {
        return null; // Still being written.
      }
    }),
  );
  return all.filter((m): m is SentMail => !!m && m.to === to && subject.test(m.subject));
}

/** Waits for the `count`th mail to this address about this subject. */
export async function waitMail(to: string, subject: RegExp, count = 1): Promise<SentMail> {
  await expect.poll(async () => (await mails(to, subject)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(count);
  return (await mails(to, subject))[count - 1]!;
}

/** The path of the link in a mail, to open on the server under test. */
export const pathIn = (mail: SentMail) => {
  const url = linkIn(mail);
  return url.pathname + url.search;
};

/** A screenshot, when SCREENSHOT_DIR says where. */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.SCREENSHOT_DIR;
  if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
}

export const codeField = (page: Page) => page.getByLabel('Code van 6 cijfers');

/** Fills in the code from the `count`th code mail and confirms. */
export async function enterCode(page: Page, email: string, { count = 1, trust = true } = {}): Promise<void> {
  await expect(codeField(page)).toBeFocused({ timeout: 30_000 });
  await codeField(page).fill(codeIn(await waitMail(email, CODE_SUBJECT, count)));
  if (!trust) await page.getByRole('checkbox', { name: 'Dit apparaat 30 dagen onthouden' }).uncheck();
  await page.getByRole('button', { name: 'Bevestigen', exact: true }).click();
}

export async function fillSignIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.getByLabel('E-mailadres').fill(email);
  await page.getByLabel('Wachtwoord', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Inloggen met wachtwoord' }).click();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /thema en uitloggen/ }).click();
  await page.getByRole('menuitem', { name: 'Uitloggen' }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
}

/** A new owner who chooses a password with the registration link, and ends up in the administration. */
export async function registerWithPassword(page: Page, user: { email: string; registrationPath: string; administration: string }, opts: { trust?: boolean } = {}): Promise<void> {
  await page.goto(user.registrationPath);
  await page.getByLabel('Wachtwoord', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Verder met wachtwoord' }).click();
  await enterCode(page, user.email, { trust: opts.trust });
  await finishOnboarding(page);
  await expect(page.getByTestId('administration-name')).toHaveText(user.administration, { timeout: 30_000 });
}

export async function openAccess(page: Page): Promise<void> {
  await page.goto('/toegang');
  await expect(page.getByRole('heading', { level: 1, name: 'Mijn toegang' })).toBeVisible({ timeout: 30_000 });
}
