import { defineConfig, devices } from '@playwright/test';

// e2e runs on its own dev server (port 3200, build folder .next-e2e) with a mocked extraction, so it
// never calls the Claude API and can run next to `pnpm dev` (3000) and the local production app (3100).
// It never reuses a running server: that could be the production app with real bookkeeping data.
const port = Number(process.env.E2E_PORT ?? 3200);
/** Nothing listens here, except the stand-in for OpenAI while a test signs in with ChatGPT. */
export const FAKE_OPENAI_PORT = port + 1;
const baseURL = `http://localhost:${port}`;
/** The backup folder the e2e server reads; inside an ignored folder, so it never is the real one. */
export const E2E_BACKUP_DIR = 'test-results/backups';

/** The folder the e2e server shares with the Expert/M converter; the test answers instead of SQL Server. */
export const E2E_EXPERTM_DIR = 'test-results/expertm';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL, trace: 'on-first-retry' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec next dev -p ${port}`,
    url: `${baseURL}/login`,
    env: { NEXT_DIST_DIR: '.next-e2e', EXTRACTION_MOCK: '1', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', OPENAI_BASE_URL: `http://127.0.0.1:${FAKE_OPENAI_PORT}/v1`, OPENAI_AUTH_URL: `http://127.0.0.1:${FAKE_OPENAI_PORT}`, APP_URL: baseURL, BACKUP_DIR: E2E_BACKUP_DIR, EXPERTM_DIR: E2E_EXPERTM_DIR, READ_ONLY_HELP_URL: 'https://verder.example/' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
