import path from 'node:path';
import { bootstrapDatabase, grantManagement, revokeManagement } from '../src/db/admin';
import { updateDatabase } from '../src/db/update';
import { getStorage } from '../src/lib/storage';
import { required, roleUrls } from './env';

// Runs before the server starts in the container: roles and database (only when a superuser URL is
// given, as in docker-compose.prod.yml), then the migrations under the owner role, with a backup first.
const managementUrl = process.env.DATABASE_MANAGEMENT_URL;
if (process.env.DATABASE_SUPERUSER_URL) {
  await bootstrapDatabase({ ...roleUrls(), managementUrl: undefined });
  console.log('Roles and database are in place.');
}
await updateDatabase({
  ownerUrl: required('DATABASE_OWNER_URL'),
  backupUrl: process.env.DATABASE_BACKUP_URL,
  backupDir: process.env.BACKUP_DIR,
  storageDir: path.resolve(process.env.STORAGE_DIR ?? './storage'),
  storage: getStorage,
});
console.log('Migrations applied.');
// The app works without the management link, so a mistake in its settings does not stop it.
try {
  if (managementUrl) {
    if (process.env.DATABASE_SUPERUSER_URL) await bootstrapDatabase({ ...roleUrls(), managementUrl });
    await grantManagement(required('DATABASE_OWNER_URL'), managementUrl);
  } else await revokeManagement(required('DATABASE_OWNER_URL'));
} catch (e) {
  console.error(`WARNING: the settings of the management link are not in effect: ${e instanceof Error ? e.message : String(e)}`);
}
