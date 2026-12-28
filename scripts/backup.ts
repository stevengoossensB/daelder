import { accessSync, constants, existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createBackup, expireBackups, pruneBackups, removeLeftovers, repairedMessage } from '../src/db/backup';
import { recipientsFrom } from '../src/db/backup-encryption';
import { getStorage } from '../src/lib/storage';
import { required } from './env';

// Writes a backup (database dump under the backup role plus every document) into BACKUP_DIR.
// Usage: pnpm backup [--dir <folder>] [--keep <n>] [--max-days <n>] [--every <hours>]
// A document that cannot be read is reported and left out; a single run then ends with exit code 1.
// --keep removes the oldest backups beyond n; --every keeps running and makes a backup every n hours.
// --max-days removes every backup that is that old, also the ones --keep leaves alone, except the newest there is.
// A damaged document in the previous backup is written again and reported.
// BACKUP_ENCRYPT_TO encrypts them for that public key (scripts/backup-key.ts).
const { values } = parseArgs({ options: { dir: { type: 'string' }, keep: { type: 'string' }, 'max-days': { type: 'string' }, every: { type: 'string' } } });
const dir = values.dir ?? required('BACKUP_DIR');
const keep = values.keep ?? process.env.BACKUP_KEEP;
const everyHours = values.every ? Number(values.every) : undefined;
if (everyHours !== undefined && !(everyHours > 0)) throw new Error('--every needs a positive number of hours');
const maxDays = Number(values['max-days'] ?? (process.env.BACKUP_MAX_DAYS || Infinity));
if (!(maxDays > 0)) throw new Error('BACKUP_MAX_DAYS (or --max-days) needs a positive number of days');
// A mistake in the key stops everything here: never a readable backup where an encrypted one was asked for.
// What is too old still goes.
const recipients = await recipientsFrom(process.env.BACKUP_ENCRYPT_TO).catch(async (e: unknown) => {
  console.error(`Backup failed: ${e instanceof Error ? e.message : String(e)}`);
  await clean();
  process.exit(1);
});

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
  const { path, manifest, repaired } = await createBackup({ backupUrl: required('DATABASE_BACKUP_URL'), storage: getStorage(), dir, recipients });
  console.log(`Backup written: ${path} (${manifest.documents.length} documents${recipients.length ? ', encrypted' : ''})`);
  if (repaired.length) console.error(repairedMessage(repaired));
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

/** Also after a backup that failed: what is too old goes, as long as one backup is left. */
async function clean(): Promise<void> {
  if (!existsSync(dir)) return;
  await removeLeftovers(dir);
  if (maxDays === Infinity) return;
  // What would become too old before the next round goes now, so that nothing gets older than maxDays.
  const hours = Math.max(maxDays * 24 - (everyHours ?? 0), 1);
  const removed = await expireBackups(dir, hours * 3_600_000);
  if (removed.length) console.log(`Removed backups of almost ${maxDays} days or older: ${removed.join(', ')}`);
}

if (everyHours === undefined) {
  try {
    if (!(await once())) process.exitCode = 1;
  } finally {
    await clean();
  }
} else {
  for (;;) {
    try {
      await once();
    } catch (e) {
      // Keep the loop alive: the next run may succeed (database restarting, disk full and cleaned up).
      console.error(`Backup failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    await clean().catch((e: unknown) => console.error(`Removing old backups failed: ${e instanceof Error ? e.message : String(e)}`));
    await new Promise((r) => setTimeout(r, everyHours * 3_600_000));
  }
}
