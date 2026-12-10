import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir:'./diagnostics',testMatch:'**/drm.spec.mjs',workers:1,timeout:90000,retries:0,
  use:{browserName:'chromium',baseURL:'http://127.0.0.1:4173',
    screenshot:'only-on-failure',trace:'retain-on-failure'},
  webServer:{command:'node scripts/browser-server.mjs',url:'http://127.0.0.1:4173/browser/streaming.html',reuseExistingServer:false}
});
