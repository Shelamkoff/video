import {test as base,expect} from '@playwright/test';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {sourceHash,viewCoveragePaths} from '../scripts/view-coverage.mjs';

const directory=process.env.VIDEO_VIEW_COVERAGE_DIR;
// Normal browser runs use the original Playwright test unchanged.
export const test=directory?base.extend({
  viewCoverage:[async({page,browserName},use,testInfo)=>{
    if(browserName!=='chromium')throw Error('V8 view coverage requires Chromium');
    await page.coverage.startJSCoverage({resetOnNavigation:false});
    try{await use()}
    finally{
      const entries=[];
      for(const entry of await page.coverage.stopJSCoverage()){
        const path=viewCoveragePaths.find(path=>entry.url==='http://127.0.0.1:4173/'+path);
        if(!path)continue;
        const source=readFileSync(new URL('../'+path,import.meta.url),'utf8');
        if(entry.source!==source)throw Error('Browser coverage source mismatch: '+path);
        entries.push({path,hash:sourceHash(source),ranges:entry.functions.flatMap(fn=>fn.ranges)});
      }
      mkdirSync(directory,{recursive:true});
      writeFileSync(join(directory,'test-'+randomUUID()+'.json'),JSON.stringify({title:testInfo.title,status:testInfo.status,entries}));
    }
  },{auto:true}]
}):base;
export {expect};
