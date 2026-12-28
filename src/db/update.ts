import { writeUpdateNotice } from '../lib/system-notices';
import { type Storage } from '../lib/storage';
import { pendingMigrations, runMigrations } from './admin';
import { createMigrationBackup, repairedMessage } from './backup';
import { recipientsFrom } from './backup-encryption';

/**
 * Updates the database when the app starts (PLAN.md fase 8, B93). Only when there is something to migrate in
 * a database that is in use, it makes a backup first. When that fails the update goes on: a migration that
 * fails is rolled back completely, and an app that does not start is worse for its user. The app then says so.
 */
export async function updateDatabase(opts: {
  ownerUrl: string;
  backupUrl: string | undefined;
  backupDir: string | undefined;
  storageDir: string;
  /** BACKUP_ENCRYPT_TO as it is in the settings. */
  encryptTo?: string;
  storage: () => Storage;
  migrationsFolder?: string;
  log?: (line: string) => void;
}): Promise<{ backup: string | null; failed: string | null }> {
  const log = opts.log ?? console.log;
  const step = await pendingMigrations(opts.ownerUrl, opts.migrationsFolder);
  let backup: string | null = null;
  let failed: string | null = null;
  if (step) {
    log(`Updating the database from ${step.from} to ${step.to}. Making a backup first...`);
    try {
      if (!opts.backupUrl || !opts.backupDir) throw new Error('DATABASE_BACKUP_URL of BACKUP_DIR ontbreekt.');
      const made = await createMigrationBackup({ backupUrl: opts.backupUrl, storage: opts.storage(), dir: opts.backupDir, step, recipients: await recipientsFrom(opts.encryptTo) });
      backup = made.path;
      log(`Backup written: ${made.path} (${made.manifest.documents.length} documents)`);
      if (made.repaired.length) log(repairedMessage(made.repaired));
      for (const m of made.manifest.missing ?? []) log(`WARNING: not in this backup: ${m.filename} (${m.key}): ${m.reason}`);
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
      log(`WARNING: no backup could be made before this update: ${failed}`);
      log('The update goes on. Check the backup folder, see docs/deploy.md.');
    }
    await writeUpdateNotice(opts.storageDir, failed);
  }
  await runMigrations(opts.ownerUrl, opts.migrationsFolder);
  return { backup, failed };
}
