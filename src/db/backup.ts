import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { assertStorageKey, type Storage } from '../lib/storage';
import { MANAGEMENT_GRANTEES, bootstrapDatabase, ensureRoles, type RoleUrls } from './admin';

/**
 * Backup and restore (PLAN.md fase 7). A backup is a folder with the database dump (pg_dump under
 * the backup role), every document from storage and a manifest with sha256 hashes. The dump and the
 * document list come from one snapshot, so the folder is consistent. Never imported by the app runtime.
 */

export const MANIFEST_VERSION = 1;
// Backups made before the app was renamed start with frugalbird-. They stay valid.
const NAME = /^(?:daelder|frugalbird)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)$/;

export interface BackupManifest {
  version: number;
  createdAt: string;
  database: { file: string; sha256: string; bytes: number };
  documents: { key: string; sha256: string; bytes: number; mimeType: string }[];
  /** Documents that could not be read from storage, or differ from the database. Left out when there are none. */
  missing?: MissingDocument[];
  /** Made just before an update changed the database: the last migration that had run, and the one to go to. */
  beforeMigration?: MigrationStep;
  /** Database users that only some installations have (the management link) and that the dump gives rights to. Left out when there are none. */
  extraRoles?: string[];
}

export interface MigrationStep {
  from: string;
  to: string;
}

export interface MissingDocument {
  key: string;
  filename: string;
  reason: string;
}

/**
 * pg_dump and pg_restore must match the server's major version. PG_TOOLS_DOCKER (an image such as
 * postgres:18) runs them from that image instead, for a host with older tools. PG_BIN_DIR points
 * at a specific installation.
 */
export function pgTool(tool: 'pg_dump' | 'pg_restore'): { cmd: string; args: string[] } {
  const image = process.env.PG_TOOLS_DOCKER;
  if (image) return { cmd: 'docker', args: ['run', '--rm', '-i', '--network', 'host', '-e', 'PGPASSWORD', image, tool] };
  const dir = process.env.PG_BIN_DIR;
  return { cmd: dir ? path.join(dir, tool) : tool, args: [] };
}

async function runTool(tool: 'pg_dump' | 'pg_restore', url: string, args: string[], io: { stdin?: string; stdout?: string }): Promise<void> {
  const { cmd, args: prefix } = pgTool(tool);
  // Every user of the computer can read the arguments of a process, so the password goes through the environment.
  const target = new URL(url);
  const password = decodeURIComponent(target.password);
  target.password = '';
  const child = spawn(cmd, [...prefix, ...args, `--dbname=${target}`], { env: { ...process.env, PGPASSWORD: password }, stdio: [io.stdin ? 'pipe' : 'ignore', io.stdout ? 'pipe' : 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => (stderr += d.toString()));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const streams = Promise.all([
    io.stdout ? pipeline(child.stdout!, createWriteStream(io.stdout)) : undefined,
    io.stdin ? pipeline(createReadStream(io.stdin), child.stdin!) : undefined,
  ]);
  const [code] = await Promise.all([exited, streams.catch((e: unknown) => e)]);
  if (code !== 0) throw new Error(`${tool} failed (exit ${code}): ${stderr.trim()}`);
  const streamError = await streams.then(() => undefined, (e: unknown) => e);
  if (streamError) throw streamError;
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function fileSha256(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
    bytes += (chunk as Buffer).byteLength;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/** The names of complete backups in a listing, oldest first: by date, not by prefix. */
function sortedBackups(names: string[]): string[] {
  const date = (n: string) => NAME.exec(n)![1]!;
  return names.filter((n) => NAME.test(n)).sort((a, b) => (date(a) < date(b) ? -1 : 1));
}

function backupName(now: Date): string {
  return `daelder-${now.toISOString().slice(0, 19).replace(/:/g, '-')}Z`;
}

/**
 * Writes a new backup folder into `dir` and returns its path. A half-written backup never has its final name.
 * A document that is missing or damaged does not stop the backup, or one lost file would leave the books without
 * any backup: it is listed under `missing` in the manifest, and the caller reports it.
 */
export async function createBackup(opts: { backupUrl: string; storage: Storage; dir: string; now?: Date; beforeMigration?: MigrationStep }): Promise<{ path: string; manifest: BackupManifest }> {
  const name = backupName(opts.now ?? new Date());
  const final = path.join(opts.dir, name);
  const partial = path.join(opts.dir, `.${name}.partial`);
  await rm(partial, { recursive: true, force: true });
  await mkdir(path.join(partial, 'documents'), { recursive: true });

  const client = new pg.Client({ connectionString: opts.backupUrl });
  await client.connect();
  try {
    // One snapshot for the dump and the document list: every document row in the dump has its file.
    await client.query('begin isolation level repeatable read read only');
    const snapshot = (await client.query<{ id: string }>('select pg_export_snapshot() as id')).rows[0]!.id;
    const dumpFile = path.join(partial, 'database.dump');
    await runTool('pg_dump', opts.backupUrl, ['--format=custom', `--snapshot=${snapshot}`], { stdout: dumpFile });
    const docs = await client.query<{ storage_key: string; sha256: string; mime_type: string; original_filename: string }>(
      'select storage_key, sha256, mime_type, original_filename from documents order by storage_key',
    );
    const extraRoles = (await client.query<{ role: string }>(MANAGEMENT_GRANTEES)).rows.map((r) => r.role);
    await client.query('commit');

    const documents: BackupManifest['documents'] = [];
    const missing: MissingDocument[] = [];
    for (const d of docs.rows) {
      assertStorageKey(d.storage_key);
      let bytes: Uint8Array;
      try {
        bytes = await opts.storage.get(d.storage_key);
        if (sha256(bytes) !== d.sha256) throw new Error('does not match its sha256 in the database');
      } catch (e) {
        missing.push({ key: d.storage_key, filename: d.original_filename, reason: e instanceof Error ? e.message : String(e) });
        continue;
      }
      const file = path.join(partial, 'documents', d.storage_key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, bytes);
      documents.push({ key: d.storage_key, sha256: d.sha256, bytes: bytes.byteLength, mimeType: d.mime_type });
    }

    const manifest: BackupManifest = {
      version: MANIFEST_VERSION,
      createdAt: (opts.now ?? new Date()).toISOString(),
      database: { file: 'database.dump', ...(await fileSha256(dumpFile)) },
      documents,
      ...(missing.length ? { missing } : {}),
      ...(opts.beforeMigration ? { beforeMigration: opts.beforeMigration } : {}),
      ...(extraRoles.length ? { extraRoles } : {}),
    };
    await writeFile(path.join(partial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await rename(partial, final);
    return { path: final, manifest };
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    await rm(partial, { recursive: true, force: true });
    throw e;
  } finally {
    await client.end();
  }
}

async function readManifest(from: string): Promise<BackupManifest | null> {
  try {
    return JSON.parse(await readFile(path.join(from, 'manifest.json'), 'utf8')) as BackupManifest;
  } catch {
    return null;
  }
}

/** Whether every document is in the backup. A manifest that cannot be read counts as no. */
async function hasAllDocuments(from: string): Promise<boolean> {
  const manifest = await readManifest(from);
  return manifest !== null && !manifest.missing?.length;
}

/** The names of the backups made before an update, oldest first. */
async function migrationBackups(dir: string): Promise<{ name: string; step: MigrationStep; createdAt: string }[]> {
  const out: { name: string; step: MigrationStep; createdAt: string }[] = [];
  for (const name of sortedBackups(await readdir(dir))) {
    const manifest = await readManifest(path.join(dir, name));
    if (manifest?.beforeMigration) out.push({ name, step: manifest.beforeMigration, createdAt: manifest.createdAt });
  }
  return out;
}

const RETRY_MS = 24 * 3_600_000;

/**
 * A backup before the update `step`. A migration that keeps failing makes the container start again and
 * again: an earlier backup for the same step, made less than a day ago, is then replaced so the disk does
 * not fill up. The earlier one goes only after the new one is complete.
 */
export async function createMigrationBackup(opts: { backupUrl: string; storage: Storage; dir: string; step: MigrationStep; now?: Date }): Promise<{ path: string; manifest: BackupManifest }> {
  const now = opts.now ?? new Date();
  await mkdir(opts.dir, { recursive: true });
  const earlier = (await migrationBackups(opts.dir)).filter((b) => {
    const age = now.getTime() - Date.parse(b.createdAt);
    return b.step.from === opts.step.from && b.step.to === opts.step.to && age >= 0 && age < RETRY_MS;
  });
  const made = await createBackup({ ...opts, now, beforeMigration: opts.step });
  // An earlier one may hold a document that is missing by now.
  if (!made.manifest.missing?.length) for (const b of earlier) if (b.name !== path.basename(made.path)) await rm(path.join(opts.dir, b.name), { recursive: true, force: true });
  return made;
}

/**
 * Removes the oldest backups in `dir` beyond `keep`. Returns the removed names. The newest backup with every
 * document always stays, also when it is older: it may hold the only copy of a document that is now missing.
 * So does the last backup from before an update: it is the way back to the previous version.
 */
export async function pruneBackups(dir: string, keep: number): Promise<string[]> {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('keep must be a positive integer');
  const names = sortedBackups(await readdir(dir));
  const cut = Math.max(0, names.length - keep);
  const beforeUpdate = (await migrationBackups(dir)).at(-1)?.name;
  let remove = names.slice(0, cut).filter((n) => n !== beforeUpdate);
  const kept = await Promise.all(names.slice(cut).map((n) => hasAllDocuments(path.join(dir, n))));
  if (!kept.includes(true)) {
    for (const n of [...remove].reverse()) {
      if (!(await hasAllDocuments(path.join(dir, n)))) continue;
      remove = remove.filter((r) => r !== n);
      break;
    }
  }
  for (const n of remove) await rm(path.join(dir, n), { recursive: true, force: true });
  return remove;
}

/** Reads the manifest and checks every file against its sha256 before anything is restored. */
export async function verifyBackup(from: string): Promise<BackupManifest> {
  const manifest = JSON.parse(await readFile(path.join(from, 'manifest.json'), 'utf8')) as BackupManifest;
  if (manifest.version !== MANIFEST_VERSION) throw new Error(`Unknown backup version ${manifest.version}`);
  const db = await fileSha256(path.join(from, manifest.database.file));
  if (db.sha256 !== manifest.database.sha256) throw new Error('The database dump does not match the manifest');
  for (const d of manifest.documents) {
    assertStorageKey(d.key);
    const f = await fileSha256(path.join(from, 'documents', d.key));
    if (f.sha256 !== d.sha256) throw new Error(`Document ${d.key} does not match the manifest`);
  }
  return manifest;
}

/**
 * The newest backup in `dir`, checked against its manifest, if it is at most `maxAgeMs` old. Throws otherwise.
 * For scripts that change closed books.
 */
export async function requireRecentBackup(dir: string, maxAgeMs: number, now = new Date()): Promise<string> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const newest = sortedBackups(names).at(-1);
  if (newest) {
    const from = path.join(dir, newest);
    const age = now.getTime() - Date.parse((await verifyBackup(from)).createdAt);
    if (age >= 0 && age <= maxAgeMs) return from;
  }
  throw new Error(`Geen backup van hooguit ${Math.round(maxAgeMs / 60_000)} minuten oud in ${dir}. Maak eerst een backup.`);
}

/**
 * Restores a backup into an empty database (created with the four roles when missing) and puts the
 * documents back into `storage`. Refuses a database that already has the schema.
 *
 * The documents go first and the database last, in one transaction. When it stops halfway, the database is
 * still empty and the restore can simply be run again.
 */
export async function restoreBackup(opts: { from: string; urls: RoleUrls; storage: Storage }): Promise<BackupManifest> {
  const manifest = await verifyBackup(opts.from);
  await bootstrapDatabase(opts.urls);
  if (manifest.extraRoles?.length) await ensureRoles(opts.urls.superuserUrl, manifest.extraRoles);

  const owner = new pg.Client({ connectionString: opts.urls.ownerUrl });
  await owner.connect();
  try {
    const r = await owner.query<{ n: number }>(`
      select (select count(*) from pg_namespace where nspname in ('auth', 'app', 'drizzle'))::int
           + (select count(*) from pg_tables where schemaname = 'public')::int as n`);
    if (r.rows[0]!.n > 0) throw new Error('The target database is not empty; restore only into an empty database');
  } finally {
    await owner.end();
  }

  for (const d of manifest.documents) {
    const bytes = new Uint8Array(await readFile(path.join(opts.from, 'documents', d.key)));
    await opts.storage.put(d.key, bytes, d.mimeType);
  }

  // As the owner role: objects become the owner's, the grants to the other roles come from the dump.
  await runTool('pg_restore', opts.urls.ownerUrl, ['--no-owner', '--exit-on-error', '--single-transaction'], {
    stdin: path.join(opts.from, manifest.database.file),
  });
  return manifest;
}
