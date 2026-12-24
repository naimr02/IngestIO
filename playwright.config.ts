import { defineConfig, devices } from '@playwright/test';
import { SUPABASE_URL } from './e2e/backend';

// Not 3000, so a running `npm run dev:web` is never tested by mistake.
const PORT = 3100;
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL, trace: 'on-first-retry' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    // A production build. NEXT_PUBLIC_ values are inlined at build time, so the
    // build has to happen here, with the stub settings below.
    command: `npm run build && npm run start -- --hostname 127.0.0.1 --port ${PORT}`,
    cwd: './apps/web',
    url: baseURL,
    timeout: 180_000,
    reuseExistingServer: false,
    env: {
      NEXT_TELEMETRY_DISABLED: '1',
      // Placeholders: `.test` never resolves, so nothing can reach a real service.
      NEXT_PUBLIC_SUPABASE_URL: SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'e2e-anon-key',
      SUPABASE_SERVICE_ROLE_KEY: 'e2e-service-role-key',
      UPSTASH_REDIS_REST_URL: '',
      UPSTASH_REDIS_REST_TOKEN: '',
      UPSTASH_REDIS_URL: '',
      WORKER_WAKE_URL: '',
    },
  },
});
