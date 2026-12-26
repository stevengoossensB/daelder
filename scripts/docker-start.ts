import path from 'node:path';
import { bootstrapDatabase } from '../src/db/admin';
import { updateDatabase } from '../src/db/update';
import { getStorage } from '../src/lib/storage';
import { required, roleUrls } from './env';

// Runs before the server starts in the container: roles and database (only when a superuser URL is
// given, as in docker-compose.prod.yml), then the migrations under the owner role, with a backup first.
if (process.env.DATABASE_SUPERUSER_URL) {
  await bootstrapDatabase(roleUrls());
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
