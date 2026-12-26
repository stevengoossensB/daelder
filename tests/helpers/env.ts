import { testRoleUrls } from './urls';

// Runs in every integration worker before the test file is imported.
const urls = testRoleUrls();
process.env.DATABASE_OWNER_URL = urls.ownerUrl;
process.env.DATABASE_APP_URL = urls.appUrl;
process.env.DATABASE_AUTH_URL = urls.authUrl;
process.env.DATABASE_BACKUP_URL = urls.backupUrl;
// Each worker serves its own HTTP port, so Better Auth's base URL is known before it is created.
process.env.APP_URL = `http://127.0.0.1:${Number(process.env.TEST_PORT_BASE ?? 4300) + Number(process.env.VITEST_POOL_ID ?? 1)}`;
process.env.BETTER_AUTH_SECRET ??= 'test-secret-test-secret-test-secret-123';
