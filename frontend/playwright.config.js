import { defineConfig, devices } from '@playwright/test';

// End-to-end tests: a real browser against the real app and a real database. The backend (e2e/server.mjs in the
// backend folder) stubs only Neo4j and the language model; everything else, including the Python sandbox, is real.
const API = 'http://localhost:3200';
const WEB = 'http://localhost:5273';

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.spec.js',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1, // one shared database
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  // Reduced motion: assertions and the contrast audit see settled screens, not frames mid-animation.
  use: { baseURL: WEB, trace: 'retain-on-failure', screenshot: 'only-on-failure', reducedMotion: 'reduce' },
  projects: [
    { name: 'desktop', testIgnore: '**/responsive.spec.js', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 5'] }, testMatch: '**/responsive.spec.js' },
  ],
  webServer: [
    { command: 'node e2e/server.mjs', cwd: '../backend', url: `${API}/api/health`, timeout: 180_000, reuseExistingServer: !process.env.CI, env: { PORT: '3200', E2E_ORIGIN: WEB } },
    { command: 'npx vite --port 5273 --strictPort', url: WEB, timeout: 60_000, reuseExistingServer: !process.env.CI, env: { VITE_API_BASE_URL: `${API}/api` } },
  ],
});
