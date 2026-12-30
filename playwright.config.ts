import { defineConfig, devices } from '@playwright/test';

// e2e builds the app and runs it on port 3200 (build folder .next-e2e) with a mocked extraction, so it never calls the
// Claude API and can run next to `pnpm dev` (3000) and the local production app (3100). A built app answers at once,
// where a dev server first compiles every page it is asked for. It never reuses a running server: that could be the
// production app with real bookkeeping data.
// A second server (port 3201) has mail on, to a folder, for tests/e2e/mail; the first one has none, as an installation
// without SMTP_URL. A built app refuses MAIL_DIR, so that one is a dev server.
const port = Number(process.env.E2E_PORT ?? 3200);
/** Nothing listens here, except the stand-in for OpenAI while a test signs in with ChatGPT. Not 3201: that is the server with mail. */
export const FAKE_OPENAI_PORT = port + 2;
/** The stand-in for Peppyrus, while a test sends or receives through Peppol. */
export const FAKE_PEPPYRUS_PORT = port + 3;
/** The stand-in for Microsoft while a test connects Office 365. */
export const FAKE_MICROSOFT_PORT = port + 4;
/** The stand-in for VIES while a test looks up a VAT number; without it VIES does not answer. */
export const FAKE_VIES_PORT = port + 5;
const baseURL = `http://localhost:${port}`;
const mailPort = Number(process.env.E2E_MAIL_PORT ?? 3201);
const mailURL = `http://localhost:${mailPort}`;
/** Where the server with mail puts what it would send. */
export const E2E_MAIL_DIR = 'test-results/mail';
/** The backup folder the e2e server reads; inside an ignored folder, so it never is the real one. */
export const E2E_BACKUP_DIR = 'test-results/backups';

/** The folder the e2e server shares with the Expert/M converter; the test answers instead of SQL Server. */
export const E2E_EXPERTM_DIR = 'test-results/expertm';

function serverEnv(appUrl: string) {
  return { EXTRACTION_MOCK: '1', VIES_URL: `http://127.0.0.1:${FAKE_VIES_PORT}/check-vat-number`, PEPPYRUS_URL: `http://127.0.0.1:${FAKE_PEPPYRUS_PORT}/v1`, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', OPENAI_BASE_URL: `http://127.0.0.1:${FAKE_OPENAI_PORT}/v1`, OPENAI_AUTH_URL: `http://127.0.0.1:${FAKE_OPENAI_PORT}`, MICROSOFT_LOGIN_URL: `http://127.0.0.1:${FAKE_MICROSOFT_PORT}`, MICROSOFT_GRAPH_URL: `http://127.0.0.1:${FAKE_MICROSOFT_PORT}`, GMAIL_SMTP_URL: 'smtp://127.0.0.1:9', GMAIL_IMAP_URL: 'imaps://127.0.0.1:9', APP_URL: appUrl, BACKUP_DIR: E2E_BACKUP_DIR, EXPERTM_DIR: E2E_EXPERTM_DIR, READ_ONLY_HELP_URL: 'https://verder.example/' };
}

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL, trace: 'on-first-retry' },
  projects: [
    { name: 'chromium', testIgnore: 'mail/**', use: { ...devices['Desktop Chrome'] } },
    // Its flows wait for mails and go through several screens.
    { name: 'mail', testMatch: 'mail/**/*.spec.ts', timeout: 90_000, use: { ...devices['Desktop Chrome'], baseURL: mailURL } },
  ],
  webServer: [
    {
      command: `pnpm exec next build && pnpm exec next start -p ${port}`,
      url: `${baseURL}/login`,
      // Empty, so that nothing from .env turns mail on here.
      env: { NEXT_DIST_DIR: '.next-e2e', SKIP_BUILD_TYPECHECK: '1', TRUSTED_PROXIES: '127.0.0.1, ::1', SMTP_URL: '', MAIL_FROM: '', MAIL_DIR: '', MICROSOFT_CLIENT_ID: '', MICROSOFT_CLIENT_SECRET: '', ...serverEnv(baseURL) },
      reuseExistingServer: false,
      timeout: 240_000,
    },
    {
      command: `pnpm exec next dev -p ${mailPort}`,
      url: `${mailURL}/login`,
      env: { NEXT_DIST_DIR: '.next-e2e-mail', SMTP_URL: '', MAIL_FROM: '', MAIL_DIR: E2E_MAIL_DIR, MICROSOFT_CLIENT_ID: 'app-id', MICROSOFT_CLIENT_SECRET: 'invented-client-secret', MICROSOFT_TENANT_ID: '', ...serverEnv(mailURL) },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
