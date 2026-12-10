import {defineConfig} from '@playwright/test';

// Diagnostics run separately from the acceptance browser matrix.
export default defineConfig({
  testDir:'./diagnostics',
  testMatch:'**/webkit-http-media.spec.mjs',
  workers:1,
  timeout:30000,
  retries:0,
  use:{browserName:'webkit',baseURL:'http://127.0.0.1:4173',viewport:{width:1440,height:1000},
    trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{command:'node scripts/browser-server.mjs',url:'http://127.0.0.1:4173/browser/streaming.html',
    reuseExistingServer:false,env:{VIDEO_MEDIA_HTTP_TRACE:'1'},stdout:'pipe',stderr:'pipe'}
});
