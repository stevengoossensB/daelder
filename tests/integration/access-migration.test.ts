import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { dropDatabase, runMigrations } from '../../src/db/admin';
import { restoreBackup } from '../../src/db/backup';
import { LocalStorage } from '../../src/lib/storage';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { type ReleaseFixture } from '../helpers/release-fixture';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 12: the owner and a viewer of every released version keep their access and role after 0018.

const RELEASES = path.resolve(import.meta.dirname, '../fixtures/releases');
const versions: string[] = [];
for (const v of await readdir(RELEASES)) if ((JSON.parse(await readFile(path.join(RELEASES, v, 'fixture.json'), 'utf8')) as ReleaseFixture).migration < '0018') versions.push(v);
const DATABASE = `${TEST_DATABASE}_access`;
const urls = inDatabase(testRoleUrls(), DATABASE);

it('covers the releases without roles', () => expect(versions.sort()).toEqual(['0.1.0', '0.2.0', '0.3.0', '0.4.0']));

describe.each(versions.sort())('an installation of %s', (version) => {
  const saved = { ...process.env };
  let fixture: ReleaseFixture;
  let work: string;
  let closePools: () => Promise<void>;
  let before: unknown[];
  const viewer = `usr_${randomUUID()}`;

  async function query(text: string, values: unknown[] = []): Promise<unknown[]> {
    const c = new pg.Client({ connectionString: urls.ownerUrl });
    await c.connect();
    try {
      return (await c.query(text, values)).rows;
    } finally {
      await c.end();
    }
  }
  const members = () => query('select to_jsonb(m) as row from memberships m order by user_id');
  const ctx = (userId: string) => ({ userId, administrationId: fixture.administrationId, source: 'ui' as const, requestId: randomUUID() });

  beforeAll(async () => {
    ensurePgTools();
    fixture = JSON.parse(await readFile(path.join(RELEASES, version, 'fixture.json'), 'utf8')) as ReleaseFixture;
    work = await mkdtemp(path.join(os.tmpdir(), 'daelder-access-'));
    await dropDatabase(urls.superuserUrl, DATABASE);
    await restoreBackup({ from: path.join(RELEASES, version, 'backup'), urls, storage: new LocalStorage(path.join(work, 'storage')) });
    await query(`insert into auth.users (id, name, email, email_verified, created_at, updated_at) values ($1, 'Kijker', 'kijker@example.test', true, now(), now())`, [viewer]);
    await query(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'viewer')`, [fixture.administrationId, viewer]);
    before = await members();
    await runMigrations(urls.ownerUrl);
    Object.assign(process.env, { DATABASE_APP_URL: urls.appUrl, DATABASE_AUTH_URL: urls.authUrl, DATABASE_OWNER_URL: urls.ownerUrl, STORAGE_DRIVER: 'local', STORAGE_DIR: path.join(work, 'storage') });
    vi.resetModules();
    ({ closePools } = await import('../../src/db/pools'));
    await closePools();
  }, 120_000);

  afterAll(async () => {
    await closePools?.();
    process.env = saved;
    await dropDatabase(urls.superuserUrl, DATABASE);
    await rm(work, { recursive: true, force: true });
  });

  it('keeps every membership as it was', async () => {
    expect(before).toHaveLength(2);
    expect(await members()).toEqual(before);
  });

  it('lets the owner work and the viewer look and export', async () => {
    const { getAdministration } = await import('../../src/services/administration');
    const { createContact } = await import('../../src/services/contacts');
    const { requestExport } = await import('../../src/services/export');
    const { getMyRights } = await import('../../src/services/members');
    expect(await getMyRights(ctx(fixture.userId))).toMatchObject({ role: 'owner', readOnlySince: null });
    await createContact(ctx(fixture.userId), { companyName: 'Na de update' });
    expect(await getMyRights(ctx(viewer))).toMatchObject({ role: 'viewer', readOnlySince: null });
    expect((await getAdministration(ctx(viewer))).id).toBe(fixture.administrationId);
    await expect(createContact(ctx(viewer), { companyName: 'x' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(await requestExport(ctx(viewer), { kind: 'tables_csv' })).toMatchObject({ exportKind: 'tables_csv' });
  });
});
