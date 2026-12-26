import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dropDatabase, pendingMigrations } from '../../src/db/admin';
import { restoreBackup, verifyBackup } from '../../src/db/backup';
import { updateDatabase } from '../../src/db/update';
import { LocalStorage } from '../../src/lib/storage';
import { SoftBrowser } from '../helpers/authenticator';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { type ReleaseFixture, releaseView } from '../helpers/release-fixture';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// B93: after an update from any released version, also when versions are skipped, the figures, closed
// periods, documents, passkeys and MCP connections are the same. Every release has an invented
// installation in tests/fixtures/releases, made by its own code (scripts/release-fixture.ts).

const RELEASES = path.resolve(import.meta.dirname, '../fixtures/releases');
const versions = (await readdir(RELEASES)).sort();
const DATABASE = `${TEST_DATABASE}_release`;
const urls = inDatabase(testRoleUrls(), DATABASE);

it('there is an installation of the current version, for the updates after it', async () => {
  const { version } = JSON.parse(await readFile(path.resolve(import.meta.dirname, '../../package.json'), 'utf8')) as { version: string };
  expect(versions, 'Run pnpm release-fixture before you release this version').toContain(version);
});

describe.each(versions)('updating from %s', (version) => {
  const folder = path.join(RELEASES, version);
  const saved = { ...process.env };
  let fixture: ReleaseFixture;
  let work: string;
  let storage: LocalStorage;
  let server: { url: string; close: () => Promise<void> };
  let closePools: () => Promise<void>;
  let outcome: Awaited<ReturnType<typeof updateDatabase>>;
  let before: Record<string, number>;
  let pending: Awaited<ReturnType<typeof pendingMigrations>>;

  /** Rows per table, so that an update that drops something shows. */
  async function counts(): Promise<Record<string, number>> {
    const c = new pg.Client({ connectionString: urls.superuserUrl.replace(/\/[^/]*$/, `/${DATABASE}`) });
    await c.connect();
    try {
      const tables = (await c.query<{ t: string }>(`select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('public', 'auth') order by 1`)).rows;
      const out: Record<string, number> = {};
      for (const { t } of tables) out[t] = (await c.query<{ n: number }>(`select count(*)::int as n from ${t}`)).rows[0]!.n;
      return out;
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    ensurePgTools();
    fixture = JSON.parse(await readFile(path.join(folder, 'fixture.json'), 'utf8')) as ReleaseFixture;
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-release-'));
    storage = new LocalStorage(path.join(work, 'storage'));
    await dropDatabase(urls.superuserUrl, DATABASE);
    await restoreBackup({ from: path.join(folder, 'backup'), urls, storage });
    before = await counts();
    pending = await pendingMigrations(urls.ownerUrl);
    outcome = await updateDatabase({ ownerUrl: urls.ownerUrl, backupUrl: urls.backupUrl, backupDir: path.join(work, 'backups'), storageDir: path.join(work, 'storage'), storage: () => storage, log: () => undefined });

    // The app as it runs after the update, on the settings of that installation.
    // An address of its own per version: Better Auth keeps the keys of an address, and looks for new ones at most every 30 seconds.
    const internal = `http://127.0.0.1:${14700 + versions.indexOf(version) * 100 + Number(process.env.VITEST_POOL_ID ?? 1)}`;
    Object.assign(process.env, {
      DATABASE_APP_URL: urls.appUrl, DATABASE_AUTH_URL: urls.authUrl, DATABASE_OWNER_URL: urls.ownerUrl,
      APP_URL: fixture.appUrl, INTERNAL_APP_URL: internal, BETTER_AUTH_SECRET: fixture.authSecret, STORAGE_DRIVER: 'local', STORAGE_DIR: path.join(work, 'storage'),
    });
    vi.resetModules();
    ({ closePools } = await import('../../src/db/pools'));
    await closePools();
    server = await (await import('../helpers/http-server')).startAppServer(internal);
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await closePools?.();
    process.env = saved;
    await dropDatabase(urls.superuserUrl, DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  const ctx = () => ({ userId: fixture.userId, administrationId: fixture.administrationId, source: 'ui' as const, requestId: randomUUID() });

  it('makes a backup first when there is something to migrate', async () => {
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(outcome.failed).toBeNull();
    if (!pending) return expect(outcome.backup).toBeNull();
    expect((await verifyBackup(outcome.backup!)).beforeMigration).toEqual(pending);
    expect(pending.from).toBe(fixture.migration);
  });

  it('keeps every row, the figures and the closed periods', async () => {
    const after = await counts();
    for (const [table, n] of Object.entries(before)) expect([table, after[table]]).toEqual([table, n]);
    const reports = await import('../../src/services/reports');
    const closing = await import('../../src/services/closing');
    // A later version may show more, but everything the old one showed is still there and the same.
    expect(await releaseView(ctx(), { ...reports, ...closing })).toMatchObject(fixture.expected as object);
  });

  it('keeps the documents readable', async () => {
    const { listPurchaseDocuments } = await import('../../src/services/purchases');
    expect((await listPurchaseDocuments(ctx())).items.map((d) => d.status).sort()).toHaveLength(2);
    const manifest = await verifyBackup(path.join(folder, 'backup'));
    for (const d of manifest.documents) expect((await storage.get(d.key)).length).toBeGreaterThan(0);
  });

  it('the passkey still signs in', async () => {
    const browser = new SoftBrowser(fixture.appUrl, server.url);
    expect((await browser.signIn(fixture.passkey)).status).toBe(200);
    expect((await browser.session())?.user.id).toBe(fixture.userId);
  });

  it('the MCP connection still works, without a new consent', async () => {
    const res = await fetch(`${server.url}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: fixture.mcp.refreshToken, client_id: fixture.mcp.clientId, resource: `${fixture.appUrl}/mcp` }).toString(),
    });
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const client = new Client({ name: 'daelder-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${(JSON.parse(text) as { access_token: string }).access_token}` } } }));
    const result = await client.callTool({ name: 'get_balance_sheet', arguments: { date: '2025-12-31' } });
    expect(result.isError ?? false).toBe(false);
    expect(result.structuredContent).toMatchObject((fixture.expected as Record<string, object>)['balance 2025']!);
    await client.close();
  });
});
