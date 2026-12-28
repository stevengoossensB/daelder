import '../helpers/storage';
import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bootstrapDatabase, dropDatabase, pendingMigrations, runMigrations } from '../../src/db/admin';
import { type BackupManifest, createMigrationBackup, pruneBackups, verifyBackup } from '../../src/db/backup';
import { updateDatabase } from '../../src/db/update';
import { LocalStorage } from '../../src/lib/storage';
import { lastBackup, systemNotices, writeUpdateNotice } from '../../src/lib/system-notices';
import { ensurePgTools, inDatabase } from '../helpers/pg-tools';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 8, "Veilig bijwerken": a backup just before a migration, and only then.

const DATABASE = `${TEST_DATABASE}_update`;
const urls = inDatabase(testRoleUrls(), DATABASE);
const MIGRATIONS = path.resolve(import.meta.dirname, '../../src/db/migrations');
let work: string;
let older: string;
let broken: string;
let dir: string;

/** The migrations folder without the last `skip` migrations, or with one more that has this sql. */
async function migrations(name: string, opts: { skip?: number; extra?: string }): Promise<string> {
  const folder = path.join(work, name);
  await cp(MIGRATIONS, folder, { recursive: true });
  const file = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(file, 'utf8')) as { entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[] };
  if (opts.skip) journal.entries.splice(-opts.skip);
  if (opts.extra) {
    const last = journal.entries.at(-1)!;
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1000, tag: '9999_test' });
    await writeFile(path.join(folder, '9999_test.sql'), opts.extra);
  }
  await writeFile(file, JSON.stringify(journal));
  return folder;
}

async function query<T extends pg.QueryResultRow>(sql: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: urls.ownerUrl });
  await c.connect();
  try {
    return (await c.query<T>(sql)).rows;
  } finally {
    await c.end();
  }
}

const storage = () => new LocalStorage(path.join(dir, 'storage'));
const update = (opts: { migrationsFolder?: string; backupDir?: string } = {}) =>
  updateDatabase({ ownerUrl: urls.ownerUrl, backupUrl: urls.backupUrl, backupDir: path.join(dir, 'backups'), storageDir: path.join(dir, 'storage'), storage, log: () => undefined, ...opts });
const backups = async () => (await readdir(path.join(dir, 'backups')).catch(() => [])).filter((n) => !n.startsWith('.'));
const notices = () => systemNotices({ APP_URL: 'http://localhost:3100', STORAGE_DIR: path.join(dir, 'storage'), BACKUP_DIR: path.join(dir, 'backups') });

beforeAll(async () => {
  ensurePgTools();
  work = await mkdtemp(path.join(os.tmpdir(), 'daelder-update-'));
  older = await migrations('older', { skip: 1 });
  broken = await migrations('broken', { extra: `create table halfway (id int);\n--> statement-breakpoint\nupdate administrations set name = 'veranderd';\n--> statement-breakpoint\nselect 1 / 0;` });
});
beforeEach(async () => {
  dir = await mkdtemp(path.join(work, 'run-'));
  await dropDatabase(urls.superuserUrl, DATABASE);
  await bootstrapDatabase(urls);
});
afterAll(async () => {
  await dropDatabase(urls.superuserUrl, DATABASE);
  await rm(work, { recursive: true, force: true });
});

describe('updating the database', () => {
  it('makes a backup of the old state just before the migration, and only then', async () => {
    // A new installation: nothing to lose, so no backup.
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await update({ migrationsFolder: older })).toEqual({ backup: null, failed: null });
    await update({ migrationsFolder: older });
    expect(await backups()).toEqual([]);

    const step = await pendingMigrations(urls.ownerUrl);
    expect(step).toMatchObject({ from: expect.stringMatching(/^00\d\d_/), to: expect.stringMatching(/^00\d\d_/) });
    const ran = (await query<{ n: number }>('select count(*)::int as n from drizzle.__drizzle_migrations'))[0]!.n;
    const { backup } = await update();
    const manifest = await verifyBackup(backup!);
    expect(manifest.beforeMigration).toEqual(step);
    expect((await query<{ n: number }>('select count(*)::int as n from drizzle.__drizzle_migrations'))[0]!.n).toBe(ran + 1);
    // The dump holds the database from before.
    const list = execFileSync('docker', ['run', '--rm', '-i', 'postgres:18', 'pg_restore', '--data-only', '--table=__drizzle_migrations', '--file=-'], { input: await readFile(path.join(backup!, 'database.dump')) }).toString();
    expect(list.split('\n').filter((l) => /^\d+\t/.test(l))).toHaveLength(ran);

    await update();
    expect(await backups()).toEqual([path.basename(backup!)]);
    expect(await notices()).toEqual([]);
  });

  it('goes on without a backup when the folder cannot be written, and says so until there is a newer one', async () => {
    await runMigrations(urls.ownerUrl, older);
    await mkdir(path.join(dir, 'backups'));
    await chmod(path.join(dir, 'backups'), 0o500);
    const { backup, failed } = await update();
    await chmod(path.join(dir, 'backups'), 0o700);
    expect(backup).toBeNull();
    expect(failed).toMatch(/EACCES/);
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
    expect(await notices()).toEqual([expect.objectContaining({ code: 'update_without_backup', message: expect.stringContaining('EACCES') })]);
    // Starting again without anything to migrate does not hide it.
    await update();
    expect(await notices()).toHaveLength(1);
    await mkdir(path.join(dir, 'backups', 'daelder-2020-01-01T00-00-00Z'));
    expect(await notices()).toHaveLength(1);
    await mkdir(path.join(dir, 'backups', 'daelder-2099-01-01T00-00-00Z'));
    expect(await notices()).toEqual([]);
  });

  it('goes on when the settings for backups are missing', async () => {
    await runMigrations(urls.ownerUrl, older);
    const { failed } = await updateDatabase({ ownerUrl: urls.ownerUrl, backupUrl: undefined, backupDir: undefined, storageDir: dir, storage, log: () => undefined });
    expect(failed).toContain('DATABASE_BACKUP_URL');
    expect(await pendingMigrations(urls.ownerUrl)).toBeNull();
  });

  it('a migration that fails halfway changes nothing, and trying again does not pile up backups', async () => {
    await runMigrations(urls.ownerUrl);
    await query(`insert into administrations (name) values ('Voor de update')`);
    const state = async () => ({
      names: await query('select name from administrations'),
      tables: await query(`select schemaname, tablename from pg_tables where schemaname in ('public', 'auth') order by 1, 2`),
      ran: await query('select hash from drizzle.__drizzle_migrations order by id'),
    });
    const before = await state();
    await expect(update({ migrationsFolder: broken })).rejects.toThrow();
    expect(await state()).toEqual(before);
    const [first] = await backups();
    await new Promise((r) => setTimeout(r, 1100));
    await expect(update({ migrationsFolder: broken })).rejects.toThrow();
    expect(await state()).toEqual(before);
    const after = await backups();
    expect(after).toHaveLength(1);
    expect(after[0]).not.toBe(first);
  });
});

describe('backups from before an update', () => {
  const fake = async (folder: string, name: string, manifest: Partial<BackupManifest>) => {
    await mkdir(path.join(folder, name), { recursive: true });
    await writeFile(path.join(folder, name, 'manifest.json'), JSON.stringify({ version: 1, ...manifest }));
  };
  const step = { from: 'a', to: 'b' };

  it('count when pruning, but the last one stays', async () => {
    const folder = path.join(dir, 'prune');
    await fake(folder, 'daelder-2026-01-01T00-00-00Z', { beforeMigration: step });
    await fake(folder, 'daelder-2026-01-02T00-00-00Z', { beforeMigration: { from: 'b', to: 'c' } });
    for (const day of ['03', '04', '05']) await fake(folder, `daelder-2026-01-${day}T00-00-00Z`, {});
    expect(await pruneBackups(folder, 2)).toEqual(['daelder-2026-01-01T00-00-00Z', 'daelder-2026-01-03T00-00-00Z']);
    expect((await readdir(folder)).sort()).toEqual(['daelder-2026-01-02T00-00-00Z', 'daelder-2026-01-04T00-00-00Z', 'daelder-2026-01-05T00-00-00Z']);
  });

  it('an older one of the same step, or one of another step, is not replaced', async () => {
    await runMigrations(urls.ownerUrl);
    const folder = path.join(dir, 'replace');
    const now = new Date('2026-06-10T12:00:00Z');
    await fake(folder, 'daelder-2026-06-01T00-00-00Z', { beforeMigration: step, createdAt: '2026-06-01T00:00:00.000Z' });
    await fake(folder, 'daelder-2026-06-10T10-00-00Z', { beforeMigration: { from: 'x', to: 'b' }, createdAt: '2026-06-10T10:00:00.000Z' });
    await fake(folder, 'daelder-2026-06-10T11-00-00Z', { beforeMigration: step, createdAt: '2026-06-10T11:00:00.000Z' });
    await createMigrationBackup({ backupUrl: urls.backupUrl, storage: storage(), dir: folder, step, now });
    expect((await readdir(folder)).sort()).toEqual(['daelder-2026-06-01T00-00-00Z', 'daelder-2026-06-10T10-00-00Z', 'daelder-2026-06-10T12-00-00Z']);
  });
});

describe('the notice about an update without a backup', () => {
  it('never throws, also when nothing can be written', async () => {
    await writeFile(path.join(dir, 'file'), '');
    await expect(writeUpdateNotice(path.join(dir, 'file'), 'x')).resolves.toBeUndefined();
  });

  it('tells that documents are missing from the newest backup, until a complete one exists', async () => {
    const BACKUP_DIR = path.join(dir, 'incomplete');
    const make = async (name: string, manifest: string) => {
      await mkdir(path.join(BACKUP_DIR, name), { recursive: true });
      await writeFile(path.join(BACKUP_DIR, name, 'manifest.json'), manifest);
    };
    const shown = async () => (await systemNotices({ APP_URL: 'http://localhost', STORAGE_DIR: dir, BACKUP_DIR })).filter((n) => n.code === 'backup_incomplete');
    expect([await lastBackup(BACKUP_DIR), await shown()]).toEqual([null, []]);
    const lost = { key: 'x', filename: 'geheim-van-een-ander.pdf', reason: 'weg' };
    await make('daelder-2026-06-01T22-30-00Z', JSON.stringify({ missing: [lost, lost] }));
    await make('.partial-x', '{}');
    const [notice] = await shown();
    expect(notice!.message).toMatch(/2 juni 2026.*00:30.*ontbreken 2 documenten.*daelder-2026-06-01T22-30-00Z/);
    expect(notice!.message).not.toContain('geheim');
    await make('daelder-2026-06-02T22-30-00Z', 'half');
    expect([await lastBackup(BACKUP_DIR), await shown()]).toEqual([{ name: 'daelder-2026-06-02T22-30-00Z', at: new Date('2026-06-02T22:30:00Z'), missing: null, encrypted: false }, []]);
    await make('daelder-2026-06-03T22-30-00Z', '{}');
    expect(await lastBackup(BACKUP_DIR)).toMatchObject({ missing: 0 });
  });

  it('tells about an address without https, but not on this computer', async () => {
    const codes = async (APP_URL: string) => (await systemNotices({ APP_URL, STORAGE_DIR: dir })).map((n) => n.code);
    expect(await codes('http://192.168.1.5:3100')).toEqual(['insecure_address']);
    for (const url of ['http://localhost:3100', 'http://127.0.0.1:3100', 'http://[::1]:3100', 'https://boek.example.test']) expect(await codes(url)).toEqual([]);
  });
});
