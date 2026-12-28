import { lastBackup } from '@/lib/system-notices';

const MOMENT = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });

/** One line about the newest backup; nothing when no backup folder is configured. */
export async function BackupStatus({ backupDir = process.env.BACKUP_DIR }: { backupDir?: string }) {
  if (!backupDir) return null;
  const last = await lastBackup(backupDir);
  return (
    <p className="mt-8 border-t border-rule pt-4 text-sm text-muted-foreground" data-testid="last-backup">
      Laatste backup: {last ? `${MOMENT.format(last.at)}${last.encrypted ? ', versleuteld' : ''}` : 'er staat nog geen backup in de backupmap.'}
    </p>
  );
}
