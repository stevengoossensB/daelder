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

// No mail, also when .env sets it up: a test that wants mail asks for it (helpers/mail.ts).
for (const name of ['SMTP_URL', 'MAIL_FROM', 'MAIL_DIR', 'INVOICE_SMTP_URL', 'INVOICE_MAIL_FROM', 'INVOICE_MAILS_PER_DAY', 'MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET', 'MICROSOFT_TENANT_ID']) process.env[name] = '';

// Never a paid call from a test: keys and choices from .env or the shell do not count, and the SDKs are
// pointed at a closed port. Empty instead of deleted, because dotenv would fill in a missing variable again.
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL', 'OPENAI_API_KEY', 'OPENAI_ADMIN_KEY', 'OPENAI_MODEL', 'EXTRACTION_PROVIDER', 'EXTRACTION_MOCK']) {
  process.env[name] = '';
}
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
process.env.OPENAI_BASE_URL = 'http://127.0.0.1:9/v1';
process.env.OPENAI_AUTH_URL = 'http://127.0.0.1:9';
// Nor a mail account of somebody.
process.env.MICROSOFT_LOGIN_URL = 'http://127.0.0.1:9';
process.env.MICROSOFT_GRAPH_URL = 'http://127.0.0.1:9';
process.env.GMAIL_SMTP_URL = 'smtp://127.0.0.1:9';
process.env.GMAIL_IMAP_URL = 'imaps://127.0.0.1:9';
