import { defineConfig, devices } from '@playwright/test';

// Whole installations in Docker (pnpm test:docker): updates of released versions, and HTTPS through Caddy.
// Each test has its own Compose project, folder and ports. Needs the image of this code:
//   docker build -t ghcr.io/jelmerijff/daelder:docker-test .
export default defineConfig({
  testDir: 'tests/docker',
  fullyParallel: true,
  // On Linux a Docker network that comes or goes breaks off a page that is loading in Chromium (ERR_NETWORK_CHANGED).
  // So one test at a time there, and a second try; a real fault fails twice. See also networkSettled.
  workers: process.env.CI ? 1 : 4,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  timeout: 150_000,
  reporter: process.env.CI ? 'github' : 'list',
  projects: [{ name: 'docker', use: { ...devices['Desktop Chrome'] } }],
});
