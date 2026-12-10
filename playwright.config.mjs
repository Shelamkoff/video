import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser',
  testIgnore: '**/external/**',
  workers: 1,
  timeout: 30000,
  projects: [
    {name:'chromium',use:{browserName:'chromium'}},
    {name:'firefox',testMatch:['**/player.spec.mjs','**/accessibility.spec.mjs','**/native-chapter-baseline.spec.mjs','**/view-lifetime.spec.mjs','**/collection-cleanup.spec.mjs'],grepInvert:/touch gestures/,use:{browserName:'firefox'}},
    {name:'webkit',testMatch:['**/player.spec.mjs','**/accessibility.spec.mjs','**/native-chapter-baseline.spec.mjs','**/view-lifetime.spec.mjs','**/collection-cleanup.spec.mjs'],grepInvert:/touch gestures/,use:{browserName:'webkit'}}
  ],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  },
  webServer: {
    command: 'node scripts/browser-server.mjs',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false
  }
});
