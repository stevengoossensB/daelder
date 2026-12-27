import { grantManagement, revokeManagement, runMigrations } from '../src/db/admin';
import { required } from './env';

await runMigrations(required('DATABASE_OWNER_URL'));
if (process.env.DATABASE_MANAGEMENT_URL) await grantManagement(required('DATABASE_OWNER_URL'), process.env.DATABASE_MANAGEMENT_URL);
else await revokeManagement(required('DATABASE_OWNER_URL'));
console.log('Migrations applied.');
