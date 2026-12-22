import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  use: { baseURL: 'http://localhost:3100', channel: process.env.CHROME_CHANNEL ?? 'chromium' },
  webServer: {
    command: 'npm start',
    url: 'http://localhost:3100/health',
    env: { PORT: '3100', LOCAL_DB: ':memory:', DATABASE_URL: '', LLM_API_KEY: '' },
    timeout: 30_000,
  },
});
