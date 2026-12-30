import { X509Certificate, createHash, randomBytes, randomUUID } from 'node:crypto';
import { cp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type Page, chromium, expect, test } from '@playwright/test';
import { SoftBrowser, createSoftPasskey } from '../helpers/authenticator';
import { clientSql } from '../helpers/oauth';
import { invoiceText, textPdf } from '../helpers/purchases';
import { addVirtualAuthenticator } from '../e2e/helpers';
import { Installation, NEW, ROOT, exec, freePort, mcpClient, networkSettled, trustCaddy } from './installation';

// A new installation on a domain, made by install.sh with deploy/docker-compose.yml: Caddy in front with
// HTTPS. The domain is localhost, for which Caddy makes a certificate of its own.

/**
 * Runs install.sh as it is. Two commands are answered differently: `docker pull` (the image was built here)
 * and the check whether a port is free (the override below puts the containers on other ports).
 */
async function install(i: Installation, version: string, settings: Record<string, string>): Promise<{ https: number; output: string }> {
  const https = await freePort();
  await cp(path.join(ROOT, 'deploy/docker-compose.yml'), i.file('docker-compose.yml'));
  await writeFile(
    i.file('docker-compose.override.yml'),
    `services:\n  app:\n    ports: !override ["127.0.0.1:${i.port}:3000"]\n  caddy:\n    ports: !override ["127.0.0.1:${https}:443"]\n`,
  );
  const bin = i.file('bin');
  const real = async (name: string) => (await exec('sh', ['-c', `command -v ${name}`])).stdout.trim();
  await exec('mkdir', [bin]);
  await writeFile(path.join(bin, 'docker'), `#!/bin/sh\n[ "$1" = pull ] && exit 0\nexec "${await real('docker')}" "$@"\n`, { mode: 0o755 });
  await writeFile(path.join(bin, 'curl'), `#!/bin/sh\nfor a; do case "$a" in http://127.0.0.1:*) exit 7 ;; esac; done\nexec "${await real('curl')}" "$@"\n`, { mode: 0o755 });
  const { stdout } = await exec('sh', [path.join(ROOT, 'install.sh')], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, COMPOSE_PROJECT_NAME: i.project, DAELDER_DIR: i.dir, ...settings, DAELDER_VERSION: version, DAELDER_EMAIL: 'robin@example.test', DAELDER_NAME: 'Robin' },
  });
  return { https, output: stdout };
}

/** Up to 0.6.2 the code stood behind a `?`. */
const token = (output: string) => /\/registreren[#?]token=(\S+)/.exec(output)?.[1] ?? '';

/** Consent on the screen, then the token. */
async function connect(page: Page, target: string, clientId: string): Promise<string> {
  const redirect = 'http://127.0.0.1:45999/callback';
  const verifier = randomBytes(32).toString('base64url');
  let callback: URL | undefined;
  await page.route(/127\.0\.0\.1:45999/, async (route) => {
    callback = new URL(route.request().url());
    await route.fulfill({ status: 200, body: 'ok' });
  });
  await page.goto(`/api/auth/oauth2/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: 'read write', state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: 'https://localhost/mcp' })}`);
  await page.getByRole('button', { name: /toestaan/i }).click();
  await expect.poll(() => callback?.searchParams.get('code') ?? null, { timeout: 15_000 }).not.toBeNull();
  const res = await fetch(`${target}/api/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: callback!.searchParams.get('code')!, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: 'https://localhost/mcp' }).toString(),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

test('install.sh on a domain: register, sign in, upload and an MCP connection over HTTPS', async () => {
  const i = await Installation.create();
  const { https, output } = await install(i, NEW, { DAELDER_DOMAIN: 'localhost' });
  await trustCaddy(`${i.project}-caddy-1`);
  const target = `https://localhost:${https}`;
  // Chromium has no list of extra authorities, and passkeys do not work on a page with a certificate error.
  const { stdout: ca } = await exec('docker', ['exec', `${i.project}-caddy-1`, 'cat', '/data/caddy/pki/authorities/local/intermediate.crt']);
  const spki = createHash('sha256').update(new X509Certificate(ca).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  await networkSettled();
  const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP localhost:443 127.0.0.1:${https}`, `--ignore-certificate-errors-spki-list=${spki}`] });
  try {
    expect(await i.read('.env')).toMatch(/^APP_URL=https:\/\/localhost$/m);
    const page = await (await browser.newContext({ baseURL: 'https://localhost' })).newPage();
    page.setDefaultTimeout(20_000);
    const refused: string[] = [];
    page.on('console', (m) => {
      if (/content security policy/i.test(m.text())) refused.push(m.text());
    });
    await addVirtualAuthenticator(page);
    await page.goto(`/registreren#token=${token(output)}`);
    await page.getByRole('button', { name: /passkey/i }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
    await page.getByRole('button', { name: /passkey|inloggen/i }).click();
    // The administration has no name yet, unlike in the other end-to-end tests.
    await page.getByLabel('Naam van je bedrijf of organisatie').fill('Verzonnen Fietsen');
    await page.getByRole('button', { name: 'Naar mijn boekhouding' }).click();
    await expect(page.getByTestId('dashboard')).toBeVisible({ timeout: 20_000 });
    // Caddy is trusted by default, so there is nothing to set.
    await expect(page.getByTestId('system-notice')).toHaveCount(0);

    await page.goto('/inkoop');
    await page.getByTestId('upload-input').setInputFiles({ name: 'bon.pdf', mimeType: 'application/pdf', buffer: Buffer.from(textPdf(invoiceText('IMG-1'))) });
    await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    const document = page.url().split('/').pop()!;
    // Without a key the app reads the text itself, with what is in the image.
    await expect(page.getByLabel('Factuurnummer')).toHaveValue('IMG-1');
    await expect(page.getByTestId('total-total')).toHaveText('EUR 121,00');

    // A photo from an iPhone is converted in a thread of its own, with a package that the image must have.
    await page.goto('/inkoop');
    await page.getByTestId('upload-input').setInputFiles('tests/fixtures/images/small.heic');
    await expect(page).toHaveURL(/\/inkoop\/[0-9a-f-]{36}$/, { timeout: 30_000 });

    const clientId = `https://client.example.test/${randomUUID()}.json`;
    await i.sql(clientSql(clientId, 'https://localhost/mcp'));
    const accessToken = await connect(page, target, clientId);
    const client = await mcpClient(target, accessToken);
    const { structuredContent } = await client.callTool({ name: 'list_purchase_documents', arguments: {} });
    expect(JSON.stringify(structuredContent)).toContain(document);
    await client.close();
    expect(refused).toEqual([]);

    // Disconnecting on the screen works at once, although the token is still valid.
    await page.goto('/toegang');
    await page.getByRole('button', { name: 'Ontkoppelen' }).first().click();
    await page.getByRole('button', { name: /^Ja, / }).click();
    await expect(page.getByText('Verzonnen assistent')).toHaveCount(0);
    await expect(mcpClient(target, accessToken)).rejects.toThrow();

    // The address of the visitor comes from Caddy; what the visitor says about it does not count.
    const statuses: number[] = [];
    for (let n = 0; n < 6; n++) {
      statuses.push(...(await Promise.all(Array.from({ length: 20 }, (_, k) => fetch(`${target}/api/auth/passkey/generate-register-options?context=x`, { headers: { 'x-forwarded-for': `203.0.113.${n * 20 + k}`, forwarded: `for=203.0.113.${n * 20 + k}` } }).then((r) => r.status)))));
    }
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(20);
    expect(statuses.filter((s) => s !== 429).length).toBeLessThanOrEqual(100);
  } finally {
    await browser.close();
    await i.remove();
  }
});

test('install.sh and the Compose file also work with the last released image', async () => {
  // Not the version in package.json: that one has no image yet in the pull request that raises it.
  const version = 'latest';
  const i = await Installation.create();
  try {
    const url = `http://localhost:${i.port}`;
    const { output } = await install(i, version, { DAELDER_URL: url });
    const browser = new SoftBrowser(url);
    const passkey = createSoftPasskey();
    expect((await browser.register(passkey, token(output))).status).toBe(200);
    expect((await browser.signIn(passkey)).status).toBe(200);
  } finally {
    await i.remove();
  }
});

test('install.sh refuses a domain for an image that was not made for the internet', async () => {
  const i = await Installation.create();
  try {
    await expect(install(i, '0.2.0', { DAELDER_DOMAIN: 'localhost' })).rejects.toThrow(/needs 0\.3\.0 or later/);
    await expect(i.read('.env')).rejects.toThrow(/ENOENT/);
  } finally {
    await exec('rm', ['-rf', i.dir]);
  }
});
