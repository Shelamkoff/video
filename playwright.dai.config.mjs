import {defineConfig} from '@playwright/test';
import external from './playwright.external.config.mjs';

export default defineConfig({...external,testMatch:'**/dai.spec.mjs',timeout:150000});
