import { existsSync } from 'node:fs';
import { cp, chmod, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { type BackupManifest } from '../../src/db/backup';
import { SoftBrowser, createSoftPasskey } from '../helpers/authenticator';
import { clientSql, connectMcp, refreshMcp } from '../helpers/oauth';
import { type ReleaseFixture } from '../helpers/release-fixture';
import { type Installation, ROOT, exec, freePort, installRelease, mcpClient, trustCaddy } from './installation';

// B93: updating is `docker compose pull && docker compose up -d`, with the Compose file and .env of the
// old version unchanged. `pull` is left out here: the new image is the one that was just built.

const RELEASES = path.join(ROOT, 'tests/fixtures/releases');

const backupsOf = async (i: Installation) => (await readdir(i.file('backups'))).filter((n) => !n.startsWith('.')).sort();
const manifest = async (i: Installation, name: string) => JSON.parse(await i.read(`backups/${name}/manifest.json`)) as BackupManifest;

/** A version without a new migration makes no backup of its own: the database stays as it was. */
async function backupsBeforeUpdating(fixture: ReleaseFixture): Promise<0 | 1> {
  // The releases have no Belgian migrations yet, so those are new for all of them (docs/beslissingen-belgie.md BE23).
  if (existsSync(path.join(ROOT, 'src/db/migrations-belgium/meta/_journal.json'))) return 1;
  const journal = JSON.parse(await readFile(path.join(ROOT, 'src/db/migrations/meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
  return journal.entries.at(-1)!.tag === fixture.migration ? 0 : 1;
}

/** Runs the update and checks that the user's own files did not change. */
async function update(i: Installation): Promise<void> {
  const files = async () => [await i.read('.env'), await i.read('docker-compose.yml')];
  const before = await files();
  await i.compose(['up', '-d', '--wait', '--pull', 'never']);
  expect(await files()).toEqual(before);
}

for (const version of ['0.1.0', '0.2.0', '0.3.0', '0.4.0', '0.5.0', '0.6.0', '0.6.1', '0.6.2']) {
  test(`${version}: the books, the passkey and the MCP connection survive the update, and there is a way back`, async () => {
    const fixture = JSON.parse(await readFile(path.join(RELEASES, version, 'fixture.json'), 'utf8')) as ReleaseFixture;
    const i = await installRelease(version, fixture);
    try {
      // An installation of that version with books in it.
      await cp(path.join(RELEASES, version, 'backup'), i.file('backups/start'), { recursive: true });
      await i.compose(['up', '-d', '--wait', 'db'], version);
      await i.compose(['run', '--rm', 'app', 'restore', '--from', '/backups/start'], version);
      await rm(i.file('backups/start'), { recursive: true });
      await i.compose(['up', '-d', '--wait'], version);
      const target = `http://127.0.0.1:${i.port}`;
      const browser = new SoftBrowser(fixture.appUrl, target);
      expect((await browser.signIn(fixture.passkey)).status).toBe(200);

      await update(i);
      // Nothing in the old settings asks for the management link, so there is none.
      expect((await i.compose(['ps', '--all', '--services'])).trim().split('\n').sort()).toEqual(['app', 'backup', 'db']);
      expect((await i.sql(`select count(*) from pg_roles where rolname like '%management%'`)).trim()).toBe('0');
      const made = [];
      for (const name of await backupsOf(i)) if ((await manifest(i, name)).beforeMigration) made.push(name);
      expect(made).toHaveLength(await backupsBeforeUpdating(fixture));
      if (made[0]) expect((await manifest(i, made[0])).beforeMigration?.from).toBe(fixture.migration);

      // Signing in again, once at most.
      expect((await browser.signIn(fixture.passkey)).status).toBe(200);
      expect((await browser.session())?.user.id).toBe(fixture.userId);
      const page = await i.page(browser, '/');
      expect(page.status).toBe(200);
      expect(page.html).toContain('data-testid="dashboard"');
      expect(page.html).not.toContain('data-testid="system-notice"');

      // No invoice in the fixture has a PDF yet, so the Chromium in the new image has to make this one.
      const invoice = (await i.sql(`select id from sales_invoices where status = 'final' order by number limit 1`)).trim();
      const pdf = await i.page(browser, `/verkoop/${invoice}/pdf`);
      expect(pdf.status).toBe(200);
      expect(pdf.headers.get('content-type')).toBe('application/pdf');
      expect(pdf.html).toMatch(/^%PDF-/);

      const check = async (refreshToken: string) => {
        const tokens = await refreshMcp(browser, fixture.mcp.clientId, refreshToken);
        const client = await mcpClient(target, tokens.access_token);
        const { structuredContent } = await client.callTool({ name: 'get_balance_sheet', arguments: { date: '2025-12-31' } });
        expect(structuredContent).toMatchObject((fixture.expected as Record<string, Record<string, unknown>>)['balance 2025']!);
        await client.close();
      };
      await check(fixture.mcp.refreshToken);

      // Going back, as in docs/deploy.md: the previous version, and the backup from just before the update if there is one.
      await i.compose(['stop', 'app', 'backup']);
      if (made[0]) {
        await i.compose(['rm', '--stop', '--force', 'db']);
        await exec('docker', ['volume', 'rm', `${i.project}_pgdata`]);
        await i.compose(['up', '-d', '--wait', 'db'], version);
        await i.compose(['run', '--rm', 'app', 'restore', '--from', `/backups/${made[0]}`], version);
      }
      await i.compose(['up', '-d', '--wait'], version);
      expect((await browser.signIn(fixture.passkey)).status).toBe(200);
      await check(fixture.mcp.refreshToken);
    } finally {
      await i.remove();
    }
  });

  test(`${version}: works after the update behind a proxy that was there already, without TRUSTED_PROXIES`, async () => {
    const fixture = JSON.parse(await readFile(path.join(RELEASES, version, 'fixture.json'), 'utf8')) as ReleaseFixture;
    const port = await freePort();
    const origin = `https://localhost:${port}`;
    const i = await installRelease(version, { appUrl: origin });
    const proxy = `${i.project}-proxy`;
    try {
      await i.compose(['up', '-d', '--wait'], version);
      await exec('docker', ['run', '-d', '--name', proxy, '--network', `${i.project}_default`, '-p', `127.0.0.1:${port}:443`, 'caddy:2', 'caddy', 'reverse-proxy', '--from', 'localhost', '--to', 'app:3000', '--internal-certs']);
      await trustCaddy(proxy);
      const command = version === '0.1.0' ? 'frugalbird' : 'daelder';
      const link = await i.compose(['exec', '-T', 'app', command, 'create-user', '--email', 'robin@example.test', '--name', 'Robin'], version);
      const passkey = createSoftPasskey();
      const browser = new SoftBrowser(origin);
      expect((await browser.register(passkey, /token=(\S+)/.exec(link)![1])).status).toBe(200);
      expect((await browser.signIn(passkey)).status).toBe(200);
      await i.sql('update administrations set onboarded_at = now()');
      const clientId = 'https://client.example.test/proxy.json';
      await i.sql(clientSql(clientId, `${origin}/mcp`));
      const tokens = await connectMcp(browser, clientId);

      await update(i);
      const made = await Promise.all((await backupsOf(i)).map((n) => manifest(i, n)));
      expect(made.filter((m) => m.beforeMigration)).toHaveLength(await backupsBeforeUpdating(fixture));

      expect((await browser.signIn(passkey)).status).toBe(200);
      const page = await i.page(browser, '/');
      expect(page.headers.get('strict-transport-security')).toBe('max-age=31536000');
      // It works, and the app says which setting tells visitors apart.
      expect(page.html).toContain('data-code="untrusted_proxy"');
      expect(page.html).toContain('TRUSTED_PROXIES=');

      const client = await mcpClient(origin, (await refreshMcp(browser, clientId, tokens.refresh_token)).access_token);
      const { structuredContent } = await client.callTool({ name: 'request_document_upload', arguments: { idempotency_key: 'docker-test' } });
      const { uploadUrl } = structuredContent as { uploadUrl: string };
      expect(uploadUrl.startsWith(origin)).toBe(true);
      const uploaded = await fetch(`${uploadUrl}&filename=bon.pdf`, { method: 'POST', body: '%PDF-1.4\n% proxy\n%%EOF\n' });
      expect(uploaded.status, await uploaded.text()).toBe(201);
      await client.close();
    } finally {
      await exec('docker', ['rm', '--force', '--volumes', proxy]).catch(() => undefined);
      await i.remove();
    }
  });
}

test('an unwritable backup folder does not stop the update, and the app says so', async () => {
  const version = '0.2.0';
  const fixture = JSON.parse(await readFile(path.join(RELEASES, version, 'fixture.json'), 'utf8')) as ReleaseFixture;
  const i = await installRelease(version, fixture);
  try {
    await cp(path.join(RELEASES, version, 'backup'), i.file('backups/start'), { recursive: true });
    await i.compose(['up', '-d', '--wait', 'db'], version);
    await i.compose(['run', '--rm', 'app', 'restore', '--from', '/backups/start'], version);
    await i.compose(['up', '-d', '--wait', 'app'], version);
    await chmod(i.file('backups'), 0o555);
    await update(i);
    const browser = new SoftBrowser(fixture.appUrl, `http://127.0.0.1:${i.port}`);
    expect((await browser.signIn(fixture.passkey)).status).toBe(200);
    expect((await i.page(browser, '/')).html).toContain('data-code="update_without_backup"');
  } finally {
    await i.remove();
  }
});
