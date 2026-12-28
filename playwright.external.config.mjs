import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir:'./browser/external',
  testMatch:'**/iframe.spec.mjs',
  workers:1,
  timeout:90000,
  use:{
    browserName:'chromium',
    // External hosts may require a browser with a licensed media module.
    channel:process.env.VIDEO_TEST_CHANNEL||undefined,
    baseURL:'http://127.0.0.1:4173',
    viewport:{width:1280,height:900},
    screenshot:'only-on-failure',
    trace:'retain-on-failure'
  },
  webServer:{
    command:'node scripts/browser-server.mjs',
    url:'http://127.0.0.1:4173/browser/streaming.html',
    reuseExistingServer:false
  }
});
