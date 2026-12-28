import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { link, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { type ReadableStream } from 'node:stream/web';
import pg from 'pg';
import { assertStorageKey, type Storage } from '../lib/storage';
import { MANAGEMENT_GRANTEES, bootstrapDatabase, ensureRoles, type RoleUrls } from './admin';
import { decrypterWith, encrypterFor } from './backup-encryption';

/**
 * Backup and restore (PLAN.md fase 7). A backup is a folder with the database dump (pg_dump under
 * the backup role), every document from storage and a manifest with sha256 hashes. The dump and the
 * document list come from one snapshot, so the folder is consistent. Never imported by the app runtime.
 *
 * Every folder is complete by itself. A document that is already in the previous backup is not written again but
 * linked to the same file on the disk (a hard link), which goes away with the last backup that holds it.
 *
 * An encrypted backup (PLAN.md fase 19) holds the same, each file encrypted by itself. Its manifest.json is readable
 * but says nothing about the books; the manifest with the names is in contents.age.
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

export const ENCRYPTED_VERSION = 2;
const DUMP = 'database.dump.age';
const CONTENTS = 'contents.age';

/** The readable part of an encrypted backup. */
export interface EncryptedManifest {
  version: typeof ENCRYPTED_VERSION;
  createdAt: string;
  encryption: 'age';
  /** The public keys it was made for. */
  recipients: string[];
  /** Every other file in the folder, as it is on the disk. */
  files: { name: string; sha256: string; bytes: number }[];
  /** How many documents could not be read; which ones is in contents.age. Left out when there are none. */
  missingCount?: number;
  beforeMigration?: MigrationStep;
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

export type RepairedDocument = Pick<MissingDocument, 'key' | 'filename'>;

export interface MadeBackup {
  path: string;
  manifest: BackupManifest;
  /** Documents of which the copy in the previous backup was damaged. This backup has a good one; older ones share the damage. */
  repaired: RepairedDocument[];
}

export function repairedMessage(repaired: RepairedDocument[]): string {
  return `WARNING: the copies of ${repaired.length} document(s) in earlier backups are damaged. This backup has good ones. Check the disk; restore an earlier backup with --skip-damaged. ${repaired.map((r) => `${r.filename} (${r.key})`).join(', ')}`;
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

async function runTool(tool: 'pg_dump' | 'pg_restore', url: string, args: string[], io: { stdin?: () => Promise<Readable>; stdout?: (out: Readable) => Promise<void> }): Promise<void> {
  const input = await io.stdin?.();
  const { cmd, args: prefix } = pgTool(tool);
  // Every user of the computer can read the arguments of a process, so the password goes through the environment.
  const target = new URL(url);
  const password = decodeURIComponent(target.password);
  target.password = '';
  const child = spawn(cmd, [...prefix, ...args, `--dbname=${target}`], { env: { ...process.env, PGPASSWORD: password }, stdio: [input ? 'pipe' : 'ignore', io.stdout ? 'pipe' : 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => (stderr += d.toString()));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const streams = Promise.all([
    io.stdout?.(child.stdout!),
    input && pipeline(input, child.stdin!),
  ]);
  const [code] = await Promise.all([exited, streams.catch((e: unknown) => e)]);
  const streamError = await streams.then(() => undefined, (e: unknown) => e);
  // A full disk or a failing encryption ends the tool too: then that is the reason, not its exit code.
  if (code !== 0) throw new Error([`${tool} failed (exit ${code})`, stderr.trim(), streamError instanceof Error ? streamError.message : ''].filter(Boolean).join(': '), { cause: streamError });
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

/** Passes everything on and keeps the hash and the size. */
function measure(): { stream: Transform; result: () => { sha256: string; bytes: number } } {
  const hash = createHash('sha256');
  let bytes = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.byteLength;
      done(null, chunk);
    },
  });
  return { stream, result: () => ({ sha256: hash.digest('hex'), bytes }) };
}

const web = (stream: Readable) => Readable.toWeb(stream) as unknown as globalThis.ReadableStream<Uint8Array>;
const node = (stream: globalThis.ReadableStream<Uint8Array>) => Readable.fromWeb(stream as unknown as ReadableStream);

/** In an encrypted backup. The key has the id of the administration in it, which nobody can guess, so this gives nothing away. */
const encryptedName = (key: string) => `documents/${sha256(Buffer.from(key))}.age`;
const ENCRYPTED_FILE = /^(?:database\.dump\.age|contents\.age|documents\/[0-9a-f]{64}\.age)$/;

/** The file with a document in the newest backup of the same kind, checked again; null when it is not in there. */
async function documentsOfPrevious(dir: string, recipients: string[]): Promise<(key: string, hash: string) => Promise<{ file: string; sha256: string; bytes: number } | 'damaged' | null>> {
  for (const name of sortedBackups(await readdir(dir)).reverse()) {
    const from = path.join(dir, name);
    const manifest = await readManifest(from);
    if (!manifest) continue;
    const same = isEncrypted(manifest) ? recipients.length > 0 && manifest.recipients.join() === recipients.join() : recipients.length === 0;
    if (!same) continue;
    const encrypted = isEncrypted(manifest) ? new Map(manifest.files.map((f) => [f.name, f.sha256])) : null;
    const readableKeys = new Set(isEncrypted(manifest) ? [] : (manifest.documents ?? []).map((d) => d.key));
    return async (key, hash) => {
      const relative = encrypted ? encryptedName(key) : path.join('documents', key);
      const expected = encrypted ? encrypted.get(relative) : hash;
      const file = path.join(from, relative);
      if (!expected || (!encrypted && !readableKeys.has(key))) return null;
      const found = await fileSha256(file).catch(() => null);
      return found?.sha256 === expected ? { file, ...found } : 'damaged';
    };
  }
  return () => Promise.resolve(null);
}

/** The names of complete backups in a listing, oldest first: by date, not by prefix. */
function sortedBackups(names: string[]): string[] {
  const date = (n: string) => NAME.exec(n)![1]!;
  return names.filter((n) => NAME.test(n)).sort((a, b) => (date(a) < date(b) ? -1 : 1));
}

/** When a backup was made, from its name. */
function madeAt(name: string): number {
  const [date, time] = NAME.exec(name)![1]!.slice(0, -1).split('T') as [string, string];
  return Date.parse(`${date}T${time.replaceAll('-', ':')}Z`);
}

function backupName(now: Date): string {
  return `daelder-${now.toISOString().slice(0, 19).replace(/:/g, '-')}Z`;
}

/** A name nobody else uses. Two backups can start in the same second, by hand and by the service: the later one takes the next second. */
async function claimName(dir: string, now: Date): Promise<{ final: string; partial: string }> {
  await mkdir(dir, { recursive: true });
  for (let at = now.getTime(); ; at += 1000) {
    const name = backupName(new Date(at));
    const claim = { final: path.join(dir, name), partial: path.join(dir, `.${name}.partial`) };
    try {
      await mkdir(claim.partial);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    if (!existsSync(claim.final)) return claim;
    await rm(claim.partial, { recursive: true });
  }
}

/**
 * Writes a new backup folder into `dir` and returns its path. A half-written backup never has its final name.
 * A document that is missing or damaged does not stop the backup, or one lost file would leave the books without
 * any backup: it is listed under `missing` in the manifest, and the caller reports it.
 *
 * With `recipients` (public keys, see recipientsFrom) everything is encrypted before it reaches the disk.
 */
export async function createBackup(opts: { backupUrl: string; storage: Storage; dir: string; now?: Date; beforeMigration?: MigrationStep; recipients?: string[] }): Promise<MadeBackup> {
  const { final, partial } = await claimName(opts.dir, opts.now ?? new Date());
  await mkdir(path.join(partial, 'documents'));
  const encrypter = opts.recipients?.length ? encrypterFor(opts.recipients) : null;
  const previous = await documentsOfPrevious(opts.dir, opts.recipients ?? []);
  const files: EncryptedManifest['files'] = [];
  const addEncrypted = async (relative: string, bytes: Uint8Array) => {
    const content = await encrypter!.encrypt(bytes);
    await writeFile(path.join(partial, relative), content);
    files.push({ name: relative, sha256: sha256(content), bytes: content.byteLength });
  };

  const client = new pg.Client({ connectionString: opts.backupUrl });
  await client.connect();
  try {
    // One snapshot for the dump and the document list: every document row in the dump has its file.
    await client.query('begin isolation level repeatable read read only');
    const snapshot = (await client.query<{ id: string }>('select pg_export_snapshot() as id')).rows[0]!.id;
    const dump = measure();
    const onDisk = measure();
    await runTool('pg_dump', opts.backupUrl, ['--format=custom', `--snapshot=${snapshot}`], {
      stdout: async (out) => {
        if (!encrypter) return pipeline(out, dump.stream, createWriteStream(path.join(partial, 'database.dump')));
        const plain = pipeline(out, dump.stream);
        const encrypted = encrypter.encrypt(web(dump.stream)).then((s) => pipeline(node(s), onDisk.stream, createWriteStream(path.join(partial, DUMP))));
        // Nobody reads the dump any more then, and pg_dump would wait for ever.
        encrypted.catch((e: unknown) => dump.stream.destroy(e instanceof Error ? e : new Error(String(e))));
        await Promise.all([plain, encrypted]);
      },
    });
    if (encrypter) files.push({ name: DUMP, ...onDisk.result() });
    const docs = await client.query<{ storage_key: string; sha256: string; mime_type: string; original_filename: string }>(
      'select storage_key, sha256, mime_type, original_filename from documents order by storage_key',
    );
    const extraRoles = (await client.query<{ role: string }>(MANAGEMENT_GRANTEES)).rows.map((r) => r.role);
    await client.query('commit');

    const documents: BackupManifest['documents'] = [];
    const missing: MissingDocument[] = [];
    const repaired: RepairedDocument[] = [];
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
      const relative = encrypter ? encryptedName(d.storage_key) : path.join('documents', d.storage_key);
      const file = path.join(partial, relative);
      await mkdir(path.dirname(file), { recursive: true });
      const earlier = await previous(d.storage_key, d.sha256);
      if (earlier === 'damaged') repaired.push({ key: d.storage_key, filename: d.original_filename });
      // Not every file system has hard links; then it is simply written again.
      const linked = earlier !== null && earlier !== 'damaged' && (await link(earlier.file, file).then(() => true, () => false));
      if (encrypter) {
        if (linked) files.push({ name: relative, sha256: earlier.sha256, bytes: earlier.bytes });
        else await addEncrypted(relative, bytes);
      } else if (!linked) await writeFile(file, bytes);
      documents.push({ key: d.storage_key, sha256: d.sha256, bytes: bytes.byteLength, mimeType: d.mime_type });
    }

    const manifest: BackupManifest = {
      version: MANIFEST_VERSION,
      createdAt: (opts.now ?? new Date()).toISOString(),
      database: { file: 'database.dump', ...dump.result() },
      documents,
      ...(missing.length ? { missing } : {}),
      ...(opts.beforeMigration ? { beforeMigration: opts.beforeMigration } : {}),
      ...(extraRoles.length ? { extraRoles } : {}),
    };
    let readable: BackupManifest | EncryptedManifest = manifest;
    if (encrypter) {
      await addEncrypted(CONTENTS, Buffer.from(JSON.stringify(manifest)));
      readable = {
        version: ENCRYPTED_VERSION,
        createdAt: manifest.createdAt,
        encryption: 'age',
        recipients: opts.recipients!,
        files,
        ...(missing.length ? { missingCount: missing.length } : {}),
        ...(opts.beforeMigration ? { beforeMigration: opts.beforeMigration } : {}),
      };
    }
    await writeFile(path.join(partial, 'manifest.json'), `${JSON.stringify(readable, null, 2)}\n`);
    await rename(partial, final);
    return { path: final, manifest, repaired };
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    await rm(partial, { recursive: true, force: true });
    throw e;
  } finally {
    await client.end();
  }
}

async function parseManifest(from: string): Promise<BackupManifest | EncryptedManifest> {
  return JSON.parse(await readFile(path.join(from, 'manifest.json'), 'utf8')) as BackupManifest | EncryptedManifest;
}

const readManifest = (from: string) => parseManifest(from).catch(() => null);

function isEncrypted(manifest: BackupManifest | EncryptedManifest): manifest is EncryptedManifest {
  return manifest.version === ENCRYPTED_VERSION;
}

/** Whether every document is in the backup. A manifest that cannot be read counts as no. */
async function hasAllDocuments(from: string): Promise<boolean> {
  const manifest = await readManifest(from);
  return manifest !== null && !(isEncrypted(manifest) ? manifest.missingCount : manifest.missing?.length);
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
export async function createMigrationBackup(opts: { backupUrl: string; storage: Storage; dir: string; step: MigrationStep; now?: Date; recipients?: string[] }): Promise<MadeBackup> {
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

/** Removes every backup of `maxAgeMs` or older, except the newest one there is. Returns the removed names. */
export async function expireBackups(dir: string, maxAgeMs: number, now = new Date()): Promise<string[]> {
  if (!(maxAgeMs > 0)) throw new Error('the maximum age must be positive');
  const removed = sortedBackups(await readdir(dir)).slice(0, -1).filter((n) => now.getTime() - madeAt(n) >= maxAgeMs);
  for (const n of removed) await rm(path.join(dir, n), { recursive: true, force: true });
  return removed;
}

/** Removes what a backup that was interrupted more than a day ago left behind. Returns the removed names. */
export async function removeLeftovers(dir: string, now = new Date()): Promise<string[]> {
  const removed = (await readdir(dir)).filter((n) => {
    const name = /^\.(.+)\.partial$/.exec(n)?.[1];
    return name !== undefined && NAME.test(name) && now.getTime() - madeAt(name) >= RETRY_MS;
  });
  for (const n of removed) await rm(path.join(dir, n), { recursive: true, force: true });
  return removed;
}

/** Checks every file of an encrypted backup as it is on the disk. Needs no key. */
async function verifyEncryptedFiles(from: string, manifest: EncryptedManifest, skipDocuments = false): Promise<void> {
  if (!manifest.files.some((f) => f.name === DUMP) || !manifest.files.some((f) => f.name === CONTENTS)) throw new Error('The backup is not complete');
  for (const f of manifest.files) {
    if (!ENCRYPTED_FILE.test(f.name)) throw new Error(`Unexpected file in the manifest: ${f.name}`);
    if (skipDocuments && f.name.startsWith('documents/')) continue;
    if ((await fileSha256(path.join(from, f.name))).sha256 !== f.sha256) throw new Error(`${f.name} does not match the manifest`);
  }
}

interface OpenBackup {
  manifest: BackupManifest;
  dump: () => Promise<Readable>;
  document: (key: string) => Promise<Uint8Array>;
}

interface OpenOptions {
  /** The secret keys, for an encrypted backup. */
  identities?: string[];
  /** Goes on without the documents that are damaged, and counts them as missing. The database must always be good. */
  skipDamaged?: boolean;
}

/** Checks everything in the backup before anything is done with it, and gives access to what is in it. */
async function openBackup(from: string, { identities = [], skipDamaged = false }: OpenOptions = {}): Promise<OpenBackup> {
  const outer = await parseManifest(from);
  let open: OpenBackup;
  if (isEncrypted(outer)) {
    if (!identities.length) throw new Error('This backup is encrypted. Give the file with the secret key: --key <file>');
    await verifyEncryptedFiles(from, outer, skipDamaged);
    const decrypter = decrypterWith(identities);
    const read = async (relative: string) => decrypter.decrypt(new Uint8Array(await readFile(path.join(from, relative))));
    let contents: Uint8Array;
    try {
      contents = await read(CONTENTS);
    } catch (e) {
      throw new Error(`This backup is encrypted for a different key: ${outer.recipients.join(', ')}`, { cause: e });
    }
    open = {
      manifest: JSON.parse(Buffer.from(contents).toString('utf8')) as BackupManifest,
      dump: async () => node(await decrypter.decrypt(web(createReadStream(path.join(from, DUMP))))),
      document: (key) => read(encryptedName(key)),
    };
  } else {
    open = {
      manifest: outer,
      dump: () => Promise.resolve(createReadStream(path.join(from, outer.database.file))),
      document: async (key) => new Uint8Array(await readFile(path.join(from, 'documents', key))),
    };
  }
  const { manifest } = open;
  if (manifest.version !== MANIFEST_VERSION) throw new Error(`Unknown backup version ${manifest.version}`);
  const hash = createHash('sha256');
  for await (const chunk of await open.dump()) hash.update(chunk as Buffer);
  if (hash.digest('hex') !== manifest.database.sha256) throw new Error('The database dump does not match the manifest');
  const damaged: MissingDocument[] = [];
  for (const d of manifest.documents) {
    assertStorageKey(d.key);
    const good = await open.document(d.key).then((bytes) => sha256(bytes) === d.sha256, (e: unknown) => {
      if (skipDamaged) return false;
      throw e;
    });
    if (good) continue;
    if (!skipDamaged) throw new Error(`Document ${d.key} does not match the manifest`);
    damaged.push({ key: d.key, filename: d.key, reason: 'damaged in the backup' });
  }
  if (!damaged.length) return open;
  const lost = new Set(damaged.map((d) => d.key));
  return { ...open, manifest: { ...manifest, documents: manifest.documents.filter((d) => !lost.has(d.key)), missing: [...(manifest.missing ?? []), ...damaged] } };
}

/** Reads the manifest and checks every file against its sha256. An encrypted backup needs one of its secret keys. */
export async function verifyBackup(from: string, identities?: string[]): Promise<BackupManifest> {
  return (await openBackup(from, { identities })).manifest;
}

/** Turns an encrypted backup into a readable one in the new folder `to`: every version of the app can restore that. */
export async function decryptBackup(opts: { from: string; to: string } & OpenOptions): Promise<BackupManifest> {
  if (existsSync(opts.to)) throw new Error(`${opts.to} already exists`);
  const { manifest, dump, document } = await openBackup(opts.from, opts);
  const partial = `${opts.to}.partial`;
  // Readable books: only for the user who runs this.
  await mkdir(partial, { recursive: true, mode: 0o700 });
  try {
    await pipeline(await dump(), createWriteStream(path.join(partial, 'database.dump')));
    for (const d of manifest.documents) {
      const file = path.join(partial, 'documents', d.key);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, await document(d.key));
    }
    await writeFile(path.join(partial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await rename(partial, opts.to);
  } catch (e) {
    await rm(partial, { recursive: true, force: true });
    throw e;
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
    const manifest = await parseManifest(from);
    // The secret key is not on this computer, so an encrypted backup is checked as it is on the disk.
    if (isEncrypted(manifest)) await verifyEncryptedFiles(from, manifest);
    else await verifyBackup(from);
    const age = now.getTime() - Date.parse(manifest.createdAt);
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
export async function restoreBackup(opts: { from: string; urls: RoleUrls; storage: Storage } & OpenOptions): Promise<BackupManifest> {
  const { manifest, dump, document } = await openBackup(opts.from, opts);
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
    await opts.storage.put(d.key, await document(d.key), d.mimeType);
  }

  // As the owner role: objects become the owner's, the grants to the other roles come from the dump.
  await runTool('pg_restore', opts.urls.ownerUrl, ['--no-owner', '--exit-on-error', '--single-transaction'], { stdin: dump });
  return manifest;
}
