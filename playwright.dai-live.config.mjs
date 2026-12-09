import {defineConfig} from '@playwright/test';
import external from './playwright.external.config.mjs';

export default defineConfig({...external,testMatch:'**/dai-live.spec.mjs',timeout:300000});
