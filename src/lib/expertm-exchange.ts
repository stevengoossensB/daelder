import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * The folder that the app shares with the Expert/M converter (docker/expertm/run.sh, docs/expertm.md). The app puts a
 * backup in it, the converter answers with records or with one word that says what went wrong. A job is named
 * `<administration>.<random>`, so nobody can ask for the dossier of another administration. The converter reads files
 * from outside, so what it writes is treated as such: no links are followed and nothing larger than the limit is read.
 */

export const MAX_BACKUP_BYTES = 2 * 1024 ** 3;
/** Of the records, unpacked. */
export const MAX_RECORD_BYTES = 80 * 1024 * 1024;

const KEEP_MS = 24 * 60 * 60_000;
const ALIVE_MS = 20_000;
const MAX_WAITING = 5;
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const FILE = new RegExp(`^(${UUID})\\.(${UUID})\\.(bak|bak\\.part|ndjson|ndjson\\.part|error|error\\.part)$`);

export type ConversionError = 'version' | 'backup' | 'structure' | 'size' | 'cents' | 'space';
const ERRORS: readonly string[] = ['version', 'backup', 'structure', 'size', 'cents', 'space'];

export type Conversion = { state: 'waiting' } | { state: 'done'; bytes: Uint8Array } | { state: 'failed'; error: ConversionError } | { state: 'gone' };

const folder = () => process.env.EXPERTM_DIR || null;

/** Whether the converter runs: it touches this file every few seconds. */
export async function converterRuns(now = Date.now()): Promise<boolean> {
  const dir = folder();
  if (!dir) return false;
  const s = await stat(path.join(dir, 'ready')).catch(() => null);
  return s !== null && now - s.mtimeMs < ALIVE_MS;
}

/** SQL Server writes its backups on "tape", or compressed. */
export function isSqlServerBackup(start: Uint8Array): boolean {
  const text = Buffer.from(start.subarray(0, 8)).toString('latin1');
  return text.startsWith('TAPE') || text.startsWith('MSSQLBAK');
}

function fileOf(administrationId: string, job: string, extension: string): string {
  const name = `${administrationId}.${job}.${extension}`;
  if (!FILE.test(name)) throw new Error('Invalid conversion job');
  return path.join(folder()!, name);
}

/** Removes what is left of this administration, and of everybody after a day. */
async function clean(administrationId: string, now = Date.now()): Promise<number> {
  const dir = folder()!;
  let waiting = 0;
  for (const name of await readdir(dir)) {
    const m = FILE.exec(name);
    if (!m) continue;
    const file = path.join(dir, name);
    const s = await stat(file).catch(() => null);
    if (m[1] === administrationId || (s && now - s.mtimeMs > KEEP_MS)) await rm(file, { force: true });
    else if (m[3]!.startsWith('bak')) waiting++;
  }
  return waiting;
}

export class ExchangeError extends Error {
  constructor(public readonly reason: 'too_large' | 'busy' | 'space') {
    super(reason);
  }
}

/** Writes a backup for the converter as it arrives, and returns the job. An earlier one of the same administration goes. */
export async function handOver(administrationId: string, chunks: AsyncIterable<Uint8Array>, max = MAX_BACKUP_BYTES): Promise<string> {
  await mkdir(folder()!, { recursive: true });
  if ((await clean(administrationId)) >= MAX_WAITING) throw new ExchangeError('busy');
  const job = randomUUID();
  const part = fileOf(administrationId, job, 'bak.part');
  let out: FileHandle | undefined;
  try {
    out = await open(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    let size = 0;
    for await (const chunk of chunks) {
      size += chunk.byteLength;
      if (size > max) throw new ExchangeError('too_large');
      await out.writeFile(chunk);
    }
    await out.close();
    out = undefined;
    await rename(part, fileOf(administrationId, job, 'bak'));
    return job;
  } catch (e) {
    await out?.close().catch(() => undefined);
    await rm(part, { force: true });
    if ((e as { code?: string }).code === 'ENOSPC') throw new ExchangeError('space');
    throw e;
  }
}

async function readAnswer(file: string, max: number): Promise<Uint8Array | null> {
  let h: FileHandle;
  try {
    h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const s = await h.stat();
    if (!s.isFile() || s.size > max) throw new ExchangeError('too_large');
    return new Uint8Array(await h.readFile());
  } finally {
    await h.close();
  }
}

/** What became of a job of this administration. */
export async function conversion(administrationId: string, job: string): Promise<Conversion> {
  if (!folder()) return { state: 'gone' };
  const word = await readAnswer(fileOf(administrationId, job, 'error'), 100);
  if (word) {
    const error = Buffer.from(word).toString('latin1').trim();
    return { state: 'failed', error: (ERRORS.includes(error) ? error : 'backup') as ConversionError };
  }
  const waiting = await stat(fileOf(administrationId, job, 'bak')).catch(() => null);
  // Looked at after the backup: the converter writes its answer first and then removes the backup.
  const bytes = await readAnswer(fileOf(administrationId, job, 'ndjson'), MAX_RECORD_BYTES);
  if (bytes) return { state: 'done', bytes };
  return waiting ? { state: 'waiting' } : { state: 'gone' };
}

/** Removes the files of a job. */
export async function forget(administrationId: string, job: string): Promise<void> {
  if (!folder()) return;
  for (const extension of ['bak', 'ndjson', 'error']) await rm(fileOf(administrationId, job, extension), { force: true });
}
