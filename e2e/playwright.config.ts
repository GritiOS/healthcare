import { defineConfig } from '@playwright/test';
import { API_ENV } from './env';

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  globalSetup: './global-setup.ts',
  use: { trace: 'off', screenshot: 'only-on-failure', deviceScaleFactor: process.env.CAPTURE_DIR ? 2 : 1 },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: [
    {
      command: 'node ../apps/api/dist/src/main.http.js',
      url: 'http://localhost:3000/health/ready',
      env: API_ENV,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @hms/web dev',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @hms/admin dev',
      url: 'http://localhost:5174',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Phase 16F: the built staff app with its production security headers (needs `pnpm build` first).
      command: 'pnpm --filter @hms/web exec vite preview --port 5183 --strictPort',
      url: 'http://localhost:5183',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @hms/booking dev',
      url: 'http://localhost:5175',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
