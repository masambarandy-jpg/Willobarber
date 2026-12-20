import { defineConfig, devices } from '@playwright/test';

// E2E walk-in : l'app web contre un vrai Django local (base jetable, SendGrid et
// Twilio simulés). Ports dédiés : ne gêne ni le backend ni l'app de développement.
// Voir backend/core/README_walk_in.md.
const API_PORT = 8001;
const WEB_PORT = 8091;

export default defineConfig({
  testDir: './tests/e2e/walk-in',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Base et boîte d'envoi partagées, remises à zéro avant chaque test.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${WEB_PORT}`,
    viewport: { width: 390, height: 844 },
    locale: 'fr-BE',
    timezoneId: 'Europe/Brussels',
    trace: 'retain-on-failure',
    launchOptions: {
      // macOS 12 : le Chromium de cette version de Playwright n'y est plus publié.
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
    },
  },
  webServer: [
    {
      command: `python tests/e2e/walk-in/server/run.py ${API_PORT}`,
      url: `http://127.0.0.1:${API_PORT}/__e2e__/outbox/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx expo start --web --port ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}`,
      env: { EXPO_PUBLIC_API_URL: `http://localhost:${API_PORT}/api`, CI: '1', EXPO_NO_TELEMETRY: '1' },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
  reporter: [['list'], ['html', { outputFolder: 'tests/playwright-report/walk-in', open: 'never' }]],
});
