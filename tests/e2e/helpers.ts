import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { type Page, expect } from '@playwright/test';
import { config } from 'dotenv';
import pg from 'pg';

config({ quiet: true });

/** Runs a query on the development database as the owner role (test setup only). */
export async function ownerQuery<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
  await c.connect();
  try {
    return (await c.query<T>(text, values)).rows;
  } finally {
    await c.end();
  }
}

/** Creates a throwaway user with its own administration (unnamed, as in the README, on request) and returns the one-time registration path. */
export function createUserWithAdministration({ named = true } = {}): { administration: string; email: string; registrationPath: string } {
  const suffix = randomUUID().slice(0, 8);
  const administration = `E2E ${suffix}`;
  const email = `e2e-${suffix}@example.test`;
  const out = execFileSync('pnpm', ['--silent', 'create-user', '--email', email, '--name', 'E2E', ...(named ? ['--administration', administration] : [])], { encoding: 'utf8' });
  const link = out.match(/https?:\/\/\S+\/registreren#token=\S+/)?.[0];
  if (!link) throw new Error(`no registration link in: ${out}`);
  const url = new URL(link);
  return { administration, email, registrationPath: url.pathname + url.hash };
}

/** Every address the page asks the server for, as in the access log of a proxy. A browser leaves out what is behind the `#`. */
export function requestedAddresses(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => seen.push(r.url().split('#')[0]!));
  return seen;
}

/** Adds Chromium's virtual WebAuthn authenticator to the page. */
export async function addVirtualAuthenticator(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

export async function registerAndSignIn(page: Page, registrationPath: string, administration: string): Promise<void> {
  await page.goto(registrationPath);
  await page.getByRole('button', { name: /passkey/i }).click();
  // The dev server may still have to compile the page, which takes a while on a CI runner.
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Inloggen met passkey' }).click();
  await finishOnboarding(page);
  await expect(page.getByTestId('administration-name')).toHaveText(administration, { timeout: 20_000 });
}

/**
 * Goes through the first setup of a new administration with what is prefilled, but without a start
 * date: the specs book in earlier years, which a start date of 1 January would skip.
 */
export async function finishOnboarding(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/start$/, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Wijzig' }).click();
  await page.getByLabel('Startdatum').fill('');
  await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
}
