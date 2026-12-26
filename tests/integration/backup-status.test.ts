import { describe, expect, it } from 'vitest';
import { BackupStatus } from '../../src/app/(app)/instellingen/backup-status';

// Issue 18: without a backup folder Instellingen says nothing about backups. The two other states are
// in tests/e2e/screens-0.4.0.spec.ts.

describe('the backup line at Instellingen', () => {
  it('is left out without BACKUP_DIR', async () => {
    expect(await BackupStatus({ backupDir: '' })).toBeNull();
  });
});
