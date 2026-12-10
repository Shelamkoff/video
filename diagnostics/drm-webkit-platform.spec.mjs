import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

const clearKeys=JSON.parse(readFileSync(new URL('../.test-media/drm/keys.json',import.meta.url),'utf8'));
const clearSource='/.test-media/drm/clear-control.mp4';

test('WebKit handles native EME availability and releases the element for an explicit clear-media open',async({page},testInfo)=>{
  await page.goto('/browser/streaming.html');
  const nativeEME=await page.evaluate(()=>typeof navigator.requestMediaKeySystemAccess==='function');
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(()=>window.shaka.polyfill.installAll());
  const video=page.locator('#media');
  const clearRequests=[];
  page.on('request',request=>{
    if(new URL(request.url()).pathname===clearSource)clearRequests.push(request.url());
  });
  await page.evaluate(()=>{
    const video=document.querySelector('#media');
    const probe=window.platformFrames={rendered:0,callback:null};
    probe.callback=video.requestVideoFrameCallback(()=>{probe.rendered++});
  });
  try{
    const outcome=await page.evaluate(async clearKeys=>{
      const {openVideoSource,createShakaSourceFactory}=await import('/src/browser.js');
      const video=document.querySelector('#media');video.muted=true;
      try{
        window.platformSession=await openVideoSource('/.test-media/drm/index.mpd',{video,factories:{
          shaka:createShakaSourceFactory(window.shaka.Player,engine=>{
            if(!engine.configure({drm:{clearKeys}}))throw Error('DRM configuration rejected');
          })
        }});
        return {opened:true,hasMediaKeys:video.mediaKeys!=null};
      }catch(error){
        // A cleanup error is not an acceptable missing-EME rejection.
        if(error instanceof AggregateError)throw error;
        return {opened:false,code:error?.code,category:error?.category,severity:error?.severity};
      }
    },clearKeys);
    await testInfo.attach('webkit-protected-open',{body:JSON.stringify({nativeEME,outcome},null,2),contentType:'application/json'});
    if(!nativeEME){
      const missing=await page.evaluate(()=>({code:window.shaka.util.Error.Code.MISSING_EME_SUPPORT,
        category:window.shaka.util.Error.Category.DRM,severity:window.shaka.util.Error.Severity.CRITICAL}));
      expect(outcome).toEqual({opened:false,...missing});
      expect(await video.evaluate(el=>el.currentTime)).toBeLessThanOrEqual(.1);
      expect(await page.evaluate(()=>window.platformFrames.rendered)).toBe(0);
    }else{
      // If the platform gains native EME, require real protected playback.
      // Other DRM errors must not be reclassified as missing EME.
      expect(outcome).toEqual({opened:true,hasMediaKeys:true});
      await page.evaluate(()=>window.platformSession.player.play());
      await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(.1);
    }
    expect(clearRequests).toEqual([]);
  }finally{
    await page.evaluate(async()=>{
      document.querySelector('#media').cancelVideoFrameCallback(window.platformFrames.callback);
      await window.platformSession?.destroy();
    });
  }
  await expect.poll(()=>video.evaluate(el=>el.mediaKeys==null),{timeout:10000}).toBe(true);
  try{
    await page.evaluate(async source=>{
      const {openVideoSource}=await import('/src/browser.js');
      const video=document.querySelector('#media');
      window.clearControl=await openVideoSource(source,{video});
      await window.clearControl.player.play();
    },clearSource);
    await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:15000}).toBeGreaterThan(.1);
    const state=await page.evaluate(()=>window.clearControl.player.getState());
    expect(state.duration).toBeGreaterThan(10);
    expect(state.duration).toBeLessThan(14);
    expect(await page.evaluate(()=>window.clearControl.source)).toEqual({kind:'native',src:clearSource});
    expect(await video.evaluate(el=>new URL(el.currentSrc).pathname)).toBe(clearSource);
  }finally{
    await page.evaluate(async()=>{
      await window.clearControl?.destroy();
      const video=document.querySelector('#media');video.pause();video.removeAttribute('src');video.load();
    });
  }
});
