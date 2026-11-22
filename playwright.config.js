import { defineConfig, devices } from '@playwright/test';

const port = process.env.DRAFTFORGE_TEST_PORT || '4317';
const baseURL = 'http://127.0.0.1:' + port;

export default defineConfig({
  testDir: './tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
    },
  }, { name: 'firefox', use: { ...devices['Desktop Firefox'] } }],
  webServer: {
    command: 'node tests/helpers/start-test-server.js',
    url: baseURL + '/api/health',
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    env: { DRAFTFORGE_TEST_PORT: port },
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
