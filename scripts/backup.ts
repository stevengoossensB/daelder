import { accessSync, constants, existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createBackup, pruneBackups } from '../src/db/backup';
import { getStorage } from '../src/lib/storage';
import { required } from './env';

// Writes a backup (database dump under the backup role plus every document) into BACKUP_DIR.
// Usage: pnpm backup [--dir <folder>] [--keep <n>] [--every <hours>]
// A document that cannot be read is reported and left out; a single run then ends with exit code 1.
// --keep removes the oldest backups beyond n; --every keeps running and makes a backup every n hours.
const { values } = parseArgs({ options: { dir: { type: 'string' }, keep: { type: 'string' }, every: { type: 'string' } } });
const dir = values.dir ?? required('BACKUP_DIR');
const keep = values.keep ?? process.env.BACKUP_KEEP;
const everyHours = values.every ? Number(values.every) : undefined;
if (everyHours !== undefined && !(everyHours > 0)) throw new Error('--every needs a positive number of hours');

// A folder that is not writable does not fix itself: stop, so the container shows as restarting
// instead of running without ever making a backup.
if (existsSync(dir)) {
  try {
    accessSync(dir, constants.W_OK);
  } catch {
    console.error(`Backup failed: ${dir} is not writable for user id ${process.getuid?.() ?? '?'}. On Linux: sudo chown ${process.getuid?.() ?? 1000} <your backup folder>`);
    process.exit(1);
  }
}

/** Returns false when documents are missing from the backup. */
async function once(): Promise<boolean> {
  const { path, manifest } = await createBackup({ backupUrl: required('DATABASE_BACKUP_URL'), storage: getStorage(), dir });
  console.log(`Backup written: ${path} (${manifest.documents.length} documents)`);
  const missing = manifest.missing ?? [];
  if (missing.length) {
    console.error(`WARNING: ${missing.length} document(s) are NOT in this backup. Put the files back in the document storage, for example from an older backup:`);
    for (const m of missing) console.error(`  ${m.filename} (${m.key}): ${m.reason}`);
  }
  if (keep) {
    const removed = await pruneBackups(dir, Number(keep));
    if (removed.length) console.log(`Removed old backups: ${removed.join(', ')}`);
  }
  return missing.length === 0;
}

if (everyHours === undefined) {
  if (!(await once())) process.exitCode = 1;
} else {
  for (;;) {
    try {
      await once();
    } catch (e) {
      // Keep the loop alive: the next run may succeed (database restarting, disk full and cleaned up).
      console.error(`Backup failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    await new Promise((r) => setTimeout(r, everyHours * 3_600_000));
  }
}
