import '../helpers/storage';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateHybridIdentity, identityToRecipient } from 'age-encryption';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dropDatabase } from '../../src/db/admin';
import { createBackup, decryptBackup, expireBackups, pruneBackups, removeLeftovers, requireRecentBackup, restoreBackup, sha256, verifyBackup } from '../../src/db/backup';
import { generateBackupKey, identitiesFrom, recipientsFrom } from '../../src/db/backup-encryption';
import { LocalStorage, type Storage, getStorage, storageKey } from '../../src/lib/storage';
import { lastBackup, systemNotices } from '../../src/lib/system-notices';
import { asOwner, createTenant } from '../helpers/db';
import { TEST_DATABASE, testRoleUrls } from '../helpers/urls';

// PLAN.md fase 19: encrypted backups, each document once on the disk, and gone after a number of days.

function ensurePgTools(): void {
  if (process.env.PG_TOOLS_DOCKER || process.env.PG_BIN_DIR) return;
  try {
    if (Number(/(\d+)/.exec(execFileSync('pg_dump', ['--version']).toString())?.[1]) >= 18) return;
  } catch {
    // no local pg_dump
  }
  process.env.PG_TOOLS_DOCKER = 'postgres:18';
}

const RESTORE_DATABASE = `${TEST_DATABASE}_encrypted`;
const original = testRoleUrls();
const withDb = (u: string) => Object.assign(new URL(u), { pathname: `/${RESTORE_DATABASE}` }).toString();
const urls = { ...original, ownerUrl: withDb(original.ownerUrl), appUrl: withDb(original.appUrl), authUrl: withDb(original.authUrl), backupUrl: withDb(original.backupUrl) };

/** Every file below `dir`, relative. */
const filesIn = async (dir: string) => (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
const at = (day: number) => new Date(Date.UTC(2027, 0, day, 3));

let work: string;
let administrationId: string;
let key: string;
let bytes: Uint8Array;
const FILENAME = 'loonstrook-van-iemand.zip';

async function addDocument(name: string): Promise<{ key: string; bytes: Uint8Array }> {
  const content = new Uint8Array(randomBytes(4096));
  const k = storageKey(administrationId, 'export', sha256(content), 'zip');
  await getStorage().put(k, content, 'application/zip');
  await asOwner(
    `insert into documents (administration_id, storage_key, original_filename, mime_type, size_bytes, sha256, kind, uploaded_via)
     values ($1, $2, $3, 'application/zip', $4, $5, 'export', 'system')`,
    [administrationId, k, name, content.byteLength, sha256(content)],
  );
  return { key: k, bytes: content };
}

beforeAll(async () => {
  ensurePgTools();
  work = await mkdtemp(path.join(os.tmpdir(), 'daelder-encrypted-'));
  ({ administrationId } = await createTenant('Versleuteld BV'));
  ({ key, bytes } = await addDocument(FILENAME));
  await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
});
afterAll(async () => {
  await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
  await rm(work, { recursive: true, force: true });
});

const make = (dir: string, day: number, recipients?: string[], storage: Storage = getStorage()) => createBackup({ backupUrl: original.backupUrl, storage, dir, now: at(day), recipients });

describe('the keys', () => {
  it('a new key opens what was made for it', async () => {
    const made = await generateBackupKey(at(1));
    expect(made.recipient).toMatch(/^age1[0-9a-z]+$/);
    expect(await recipientsFrom(made.recipient)).toEqual([made.recipient]);
    expect(identitiesFrom(made.file)).toHaveLength(1);
    expect(made.file).toContain(`# public key: ${made.recipient}`);
  });

  it('nothing filled in means no encryption, more than one is possible', async () => {
    const [a, b] = [(await generateBackupKey()).recipient, (await generateBackupKey()).recipient];
    expect(await Promise.all([undefined, '', '  '].map(recipientsFrom))).toEqual([[], [], []]);
    expect(await recipientsFrom(`${a}, ${b}`)).toEqual([a, b].sort());
  });

  it('a wrong value is an error, and never repeats a secret key', async () => {
    for (const wrong of ['age1kapot', 'ja']) await expect(recipientsFrom(wrong)).rejects.toThrow(/BACKUP_ENCRYPT_TO/);
    const secret = identitiesFrom((await generateBackupKey()).file)[0]!;
    let message = '';
    try {
      await recipientsFrom(secret);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/secret key/);
    expect(message).not.toContain(secret);
    expect(() => identitiesFrom('# only a comment\n')).toThrow(/no key/i);
  });
});

it('keys that cannot be used together are refused, and a backup with them fails instead of waiting for ever', async () => {
  const classic = (await generateBackupKey()).recipient;
  const quantum = await identityToRecipient(await generateHybridIdentity());
  await expect(recipientsFrom(quantum)).resolves.toEqual([quantum]);
  await expect(recipientsFrom(`${classic},${quantum}`)).rejects.toThrow(/cannot be used together/);
  const dir = path.join(work, 'mixed');
  await expect(make(dir, 1, [classic, quantum])).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
}, 20_000);

describe('an encrypted backup', () => {
  it('shows nothing without the key, and gives everything back with it', async () => {
    const { recipient, file } = await generateBackupKey();
    const dir = path.join(work, 'secret');
    const { path: from, manifest } = await make(dir, 1, [recipient]);
    expect(manifest.documents.map((d) => d.key)).toContain(key);

    // Not the names, not the administration, not the hash of a document, not a word from the database.
    const files = await filesIn(from);
    for (const name of files) {
      const content = await readFile(path.join(from, name));
      for (const word of [administrationId, sha256(bytes), FILENAME, 'Versleuteld BV', 'PGDMP']) {
        expect(name, name).not.toContain(word);
        expect(content.includes(word), `${word} in ${name}`).toBe(false);
      }
      expect(content.includes(Buffer.from(bytes.slice(0, 32)))).toBe(false);
    }
    expect(files.filter((n) => !n.endsWith('.age'))).toEqual(['manifest.json']);

    const identities = identitiesFrom(file);
    await expect(verifyBackup(from, identities)).resolves.toEqual(manifest);
    const storage = new LocalStorage(path.join(work, 'secret-storage'));
    await expect(restoreBackup({ from, urls, storage })).rejects.toThrow(/encrypted/);
    await expect(restoreBackup({ from, urls, storage, identities: identitiesFrom((await generateBackupKey()).file) })).rejects.toThrow(/different key/);
    await restoreBackup({ from, urls, storage, identities });
    expect(sha256(await storage.get(key))).toBe(sha256(bytes));
    const [row] = await asOwnerOf(RESTORE_DATABASE, 'select original_filename from documents where storage_key = $1', [key]);
    expect(row).toEqual({ original_filename: FILENAME });
  });

  it('each of several keys opens it', async () => {
    const keys = [await generateBackupKey(), await generateBackupKey()];
    const { path: from, manifest } = await make(path.join(work, 'two'), 1, await recipientsFrom(keys.map((k) => k.recipient).join(',')));
    for (const k of keys) await expect(verifyBackup(from, identitiesFrom(k.file))).resolves.toEqual(manifest);
  });

  it('that was changed is refused, also without the key', async () => {
    const { recipient, file } = await generateBackupKey();
    const dir = path.join(work, 'changed');
    const { path: from } = await make(dir, 1, [recipient]);
    await expect(requireRecentBackup(dir, 3_600_000, at(1))).resolves.toBe(from);
    for (const name of ['database.dump.age', 'contents.age', (await filesIn(from)).find((n) => n.startsWith('documents'))!]) {
      const target = path.join(from, name);
      const good = await readFile(target);
      const bad = Buffer.from(good);
      bad.writeUInt8(bad.readUInt8(bad.length - 1) ^ 0xff, bad.length - 1);
      await writeFile(target, bad);
      await expect(verifyBackup(from, identitiesFrom(file)), name).rejects.toThrow(/does not match/);
      await expect(requireRecentBackup(dir, 3_600_000, at(1)), name).rejects.toThrow(/does not match/);
      await writeFile(target, good);
    }
    await expect(verifyBackup(from, identitiesFrom(file))).resolves.toBeTruthy();
  });

  it('can be made readable, as a folder that every earlier version restores', async () => {
    const { recipient, file } = await generateBackupKey();
    const { path: from, manifest } = await make(path.join(work, 'readable'), 1, [recipient]);
    const to = path.join(work, 'readable-again');
    await decryptBackup({ from, to, identities: identitiesFrom(file) });
    expect(JSON.parse(await readFile(path.join(to, 'manifest.json'), 'utf8'))).toEqual(manifest);
    expect(manifest.version).toBe(1);
    await expect(verifyBackup(to)).resolves.toEqual(manifest);
    expect((await readFile(path.join(to, 'database.dump'))).subarray(0, 5).toString()).toBe('PGDMP');
    // Never over something that is there.
    await expect(decryptBackup({ from, to, identities: identitiesFrom(file) })).rejects.toThrow(/already exists/);
  });

  it('that misses a document says how many in the app, and the name only in the encrypted part', async () => {
    const { recipient, file } = await generateBackupKey();
    const real = getStorage();
    const dir = path.join(work, 'missing');
    const { path: from, manifest } = await make(dir, 1, [recipient], { put: (...a) => real.put(...a), get: (k) => (k.includes(administrationId) ? Promise.reject(new Error('weg')) : real.get(k)) });
    const count = manifest.missing!.length;
    expect(count).toBeGreaterThan(0);
    expect(await readFile(path.join(from, 'manifest.json'), 'utf8')).not.toContain(FILENAME);
    expect((await verifyBackup(from, identitiesFrom(file))).missing).toEqual(manifest.missing);
    expect(await lastBackup(dir)).toMatchObject({ missing: count, encrypted: true });
    const notice = (await systemNotices({ BACKUP_DIR: dir, STORAGE_DIR: work })).find((n) => n.code === 'backup_incomplete')!;
    expect(notice.message).toContain('docker compose logs backup');
    expect(notice.message).not.toContain('manifest.json');
  });
});

describe('a document that did not change', () => {
  const inode = async (file: string) => (await stat(file)).ino;

  it('is on the disk once, and stays when the first backup goes', async () => {
    const { recipient, file } = await generateBackupKey();
    for (const recipients of [undefined, [recipient]]) {
      const dir = path.join(work, recipients ? 'once-encrypted' : 'once');
      const one = await make(dir, 1, recipients);
      const two = await make(dir, 2, recipients);
      const name = recipients ? path.join('documents', `${sha256(Buffer.from(key))}.age`) : path.join('documents', key);
      expect(await inode(path.join(one.path, name))).toBe(await inode(path.join(two.path, name)));
      await rm(one.path, { recursive: true });
      await expect(verifyBackup(two.path, recipients && identitiesFrom(file))).resolves.toEqual(two.manifest);
    }
  });

  it('is written again when the earlier copy is damaged', async () => {
    const { recipient, file } = await generateBackupKey();
    for (const recipients of [undefined, [recipient]]) {
      const dir = path.join(work, recipients ? 'heal-encrypted' : 'heal');
      const one = await make(dir, 1, recipients);
      const name = recipients ? path.join('documents', `${sha256(Buffer.from(key))}.age`) : path.join('documents', key);
      expect(one.repaired).toEqual([]);
      await writeFile(path.join(one.path, name), 'kapot');
      const two = await make(dir, 2, recipients);
      expect(two.repaired).toEqual([{ key, filename: FILENAME }]);
      await expect(verifyBackup(two.path, recipients && identitiesFrom(file))).resolves.toEqual(two.manifest);
      expect((await make(dir, 3, recipients)).repaired).toEqual([]);

      // The books in the damaged one are still there: only when asked, and it says what is lost.
      const to = path.join(dir, 'open');
      const identities = recipients && identitiesFrom(file);
      await expect(decryptBackup({ from: one.path, to, identities })).rejects.toThrow(/does not match/);
      const without = await decryptBackup({ from: one.path, to, identities, skipDamaged: true });
      expect(without.missing?.map((m) => m.key)).toContain(key);
      expect(without.documents).toEqual(one.manifest.documents.filter((d) => d.key !== key));
      await expect(verifyBackup(to)).resolves.toEqual(without);
    }
  });

  it('a damaged database is never skipped', async () => {
    const { path: from } = await make(path.join(work, 'bad-dump'), 1);
    await writeFile(path.join(from, 'database.dump'), 'kapot');
    await expect(decryptBackup({ from, to: path.join(work, 'bad-dump-open'), skipDamaged: true })).rejects.toThrow(/database dump does not match/);
  });

  it('is never shared with a readable backup or one for another key', async () => {
    const [a, b] = [await generateBackupKey(), await generateBackupKey()];
    const dir = path.join(work, 'switch');
    await make(dir, 1);
    const first = await make(dir, 2, [a.recipient]);
    const second = await make(dir, 3, [b.recipient]);
    await expect(verifyBackup(first.path, identitiesFrom(a.file))).resolves.toBeTruthy();
    await expect(verifyBackup(second.path, identitiesFrom(b.file))).resolves.toBeTruthy();
    await expect(verifyBackup(second.path, identitiesFrom(a.file))).rejects.toThrow(/different key/);
  });
});

it('two backups in the same second both succeed', async () => {
  const dir = path.join(work, 'same-second');
  const made = await Promise.all([make(dir, 1), make(dir, 1), make(dir, 1)]);
  expect(made.map((m) => path.basename(m.path)).sort()).toEqual(['00', '01', '02'].map((s) => `daelder-2027-01-01T03-00-${s}Z`));
  for (const m of made) await expect(verifyBackup(m.path)).resolves.toEqual(m.manifest);
  expect((await readdir(dir)).filter((n) => n.startsWith('.'))).toEqual([]);
});

describe('after a number of days', () => {
  const DAY = 86_400_000;
  const folder = async (dir: string, day: number, manifest: object = {}) => {
    const name = `daelder-2027-01-${String(day).padStart(2, '0')}T03-00-00Z`;
    await mkdir(path.join(dir, name), { recursive: true });
    await writeFile(path.join(dir, name, 'manifest.json'), JSON.stringify(manifest));
    return name;
  };

  it('a backup goes, also the one from before an update and the last one with every document', async () => {
    const dir = path.join(work, 'expire');
    const names = [await folder(dir, 1), await folder(dir, 2, { beforeMigration: { from: 'a', to: 'b' }, createdAt: at(2) }), await folder(dir, 20, { missing: [{}] }), await folder(dir, 31, { missing: [{}] })];
    expect(await pruneBackups(dir, 30)).toEqual([]);
    expect(await expireBackups(dir, 30 * DAY, at(32))).toEqual(names.slice(0, 2));
    expect((await readdir(dir)).sort()).toEqual(names.slice(2));
  });

  it('exactly on the day it goes, a second earlier not yet', async () => {
    const dir = path.join(work, 'edge');
    const [old] = [await folder(dir, 1), await folder(dir, 2)];
    expect(await expireBackups(dir, 5 * DAY, new Date(at(6).getTime() - 1000))).toEqual([]);
    expect(await expireBackups(dir, 5 * DAY, at(6))).toEqual([old]);
  });

  it('the newest always stays, and nothing else in the folder is touched', async () => {
    const dir = path.join(work, 'newest');
    const newest = await folder(dir, 1);
    await mkdir(path.join(dir, 'mijn-map'));
    expect(await expireBackups(dir, DAY, at(31))).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual([newest, 'mijn-map']);
    await expect(expireBackups(dir, 0, at(31))).rejects.toThrow();
  });

  it('what an interrupted backup left goes after a day', async () => {
    const dir = path.join(work, 'leftovers');
    for (const n of ['.daelder-2027-01-01T03-00-00Z.partial', '.daelder-2027-01-03T03-00-00Z.partial', '.iets-anders']) await mkdir(path.join(dir, n), { recursive: true });
    expect(await removeLeftovers(dir, at(3))).toEqual(['.daelder-2027-01-01T03-00-00Z.partial']);
    expect((await readdir(dir)).sort()).toEqual(['.daelder-2027-01-03T03-00-00Z.partial', '.iets-anders']);
  });
});

describe('a backup made by an earlier version', () => {
  it('is still restored', async () => {
    const from = path.join(work, 'from-0.5.0');
    await cp(path.resolve('tests/fixtures/releases/0.5.0/backup'), from, { recursive: true });
    await dropDatabase(original.superuserUrl, RESTORE_DATABASE);
    await expect(restoreBackup({ from, urls, storage: new LocalStorage(path.join(work, 'old-storage')) })).resolves.toMatchObject({ version: 1 });
  });
});

async function asOwnerOf(database: string, query: string, values: unknown[]): Promise<Record<string, unknown>[]> {
  const { default: pg } = await import('pg');
  // The superuser, because the tables let their owner see only the active administration.
  const client = new pg.Client({ connectionString: Object.assign(new URL(original.superuserUrl), { pathname: `/${database}` }).toString() });
  await client.connect();
  try {
    return (await client.query<Record<string, unknown>>(query, values)).rows;
  } finally {
    await client.end();
  }
}
