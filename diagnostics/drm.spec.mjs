import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';

const clearKeys=JSON.parse(readFileSync(new URL('../.test-media/drm/keys.json',import.meta.url),'utf8'));
const keyIds=Object.keys(clearKeys);

// Probe the actual fixture codecs independently of the library and SDK. This
// is diagnostic evidence, not a substitute for the strict playback tests.
const manifest=readFileSync(new URL('../.test-media/drm/index.mpd',import.meta.url),'utf8');
const codecs=[...new Set([...manifest.matchAll(/\bcodecs="([^"]+)"/g)].map(match=>match[1]))];
const audio=codecs.find(codec=>codec.startsWith('mp4a.'));
const videoCodec=codecs.find(codec=>codec.startsWith('avc1.'));

test('native EME capability for the generated ClearKey CENC fixture',async({page,browserName},testInfo)=>{
  expect(audio,'fixture AAC codec').toBeTruthy();
  expect(videoCodec,'fixture AVC codec').toBeTruthy();
  await page.goto('/browser/streaming.html');
  const evidence=await page.evaluate(async({audio,videoCodec})=>{
    const audioType='audio/mp4; codecs="'+audio+'"';
    const videoType='video/mp4; codecs="'+videoCodec+'"';
    const mse=window.MediaSource??window.ManagedMediaSource;
    const result={secureContext:window.isSecureContext,eme:typeof navigator.requestMediaKeySystemAccess==='function',
      audioType,videoType,mseAudio:mse?.isTypeSupported(audioType)??null,mseVideo:mse?.isTypeSupported(videoType)??null,
      supported:false,configuration:null,error:null};
    if(!result.eme){result.error={name:'Unavailable',message:'Native EME API is not exposed'};return result}
    try{
      const access=await navigator.requestMediaKeySystemAccess('org.w3.clearkey',[{
        initDataTypes:['cenc'],audioCapabilities:[{contentType:audioType,encryptionScheme:'cenc'}],
        videoCapabilities:[{contentType:videoType,encryptionScheme:'cenc'}],
        distinctiveIdentifier:'optional',persistentState:'optional',sessionTypes:['temporary']
      }]);
      result.supported=access.keySystem==='org.w3.clearkey';
      result.configuration=access.getConfiguration();
    }catch(error){result.error={name:error?.name??'Error',message:error?.message??String(error)}}
    return result;
  },{audio,videoCodec});
  console.log('ClearKey capability '+JSON.stringify({browserName,...evidence}));
  await testInfo.attach('clearkey-capability',{body:JSON.stringify(evidence,null,2),contentType:'application/json'});
  expect(evidence.supported,JSON.stringify(evidence)).toBe(true);
});

test('owned Shaka session plays protected DASH with real ClearKey and releases media for another protected session',async({page})=>{
  expect(keyIds).toHaveLength(2);
  await page.goto('/browser/streaming.html');
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(()=>window.shaka.polyfill.installAll());
  const video=page.locator('#media');
  for(let round=0;round<2;round++){
    try{
      const opened=await page.evaluate(async clearKeys=>{
        const {openVideoSource,createShakaSourceFactory}=await import('/src/browser.js');
        const video=document.querySelector('#media');
        video.muted=true;
        let engine,configured=0;
        const session=await openVideoSource('/.test-media/drm/index.mpd',{video,factories:{
          shaka:createShakaSourceFactory(window.shaka.Player,value=>{
            engine=value;configured++;
            if(!engine.configure({drm:{clearKeys},streaming:{bufferingGoal:6}}))throw Error('DRM configuration rejected');
          })
        }});
        window.drmSession={session,engine};
        return {source:session.source,configured,keySystem:engine.keySystem(),hasMediaKeys:video.mediaKeys!==null};
      },clearKeys);
      expect(opened).toEqual({source:{kind:'shaka',src:'/.test-media/drm/index.mpd'},configured:1,
        keySystem:'org.w3.clearkey',hasMediaKeys:true});
      await expect.poll(()=>page.evaluate(ids=>ids.every(id=>window.drmSession.engine.getKeyStatuses()[id]==='usable'),keyIds),{timeout:15000}).toBe(true);
      await expect.poll(()=>video.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
      await page.evaluate(()=>window.drmSession.session.player.play());
      await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(.1);
      await expect.poll(()=>page.evaluate(async()=> (await window.drmSession.session.player.getPlaybackDiagnostics()).totalVideoFrames??0),{timeout:10000}).toBeGreaterThan(0);
      const state=await page.evaluate(async()=>{
        const {player}=window.drmSession.session;await player.pause();return player.getState();
      });
      expect(state.paused).toBe(true);expect(state.duration).toBeGreaterThan(10);expect(state.duration).toBeLessThan(14);
      await page.evaluate(()=>window.drmSession.session.player.seek(7));
      await expect.poll(()=>video.evaluate(el=>el.seeking),{timeout:10000}).toBe(false);
      await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(7,1);
      await page.evaluate(()=>window.drmSession.session.player.play());
      await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(7.1);
    }finally{
      await page.evaluate(async()=>{if(window.drmSession)await window.drmSession.session.destroy()});
    }
    expect(await page.evaluate(()=>window.drmSession.session.player.destroyed)).toBe(true);
    await expect.poll(()=>video.evaluate(el=>el.mediaKeys===null),{timeout:10000}).toBe(true);
    await page.evaluate(()=>{delete window.drmSession});
  }
});

test('denied ClearKey license fails without rendering and releases the element for authorized playback',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(()=>window.shaka.polyfill.installAll());
  const video=page.locator('#media');
  try{
    await page.evaluate(async clearKeys=>{
      const {openVideoSource,createShakaSourceFactory}=await import('/src/browser.js');
      const video=document.querySelector('#media');video.muted=true;
      const probe=window.deniedDrm={session:null,licenseRequests:0,rendered:0,codes:[],frame:null};
      probe.frame=video.requestVideoFrameCallback(()=>{probe.rendered++});
      const {LICENSE}=window.shaka.net.NetworkingEngine.RequestType;
      const factory=createShakaSourceFactory(window.shaka.Player,engine=>{
        engine.addEventListener('error',event=>probe.codes.push(event.detail.code));
        if(!engine.configure({drm:{clearKeys}}))throw Error('DRM configuration rejected');
        // Deny only this synthetic fixture's real EME license exchange.
        engine.getNetworkingEngine().registerRequestFilter(type=>{
          if(type===LICENSE){probe.licenseRequests++;throw Error('Test license denied by host')}
        });
      });
      try{
        probe.session=await openVideoSource('/.test-media/drm/index.mpd',{video,factories:{shaka:factory}});
      }catch(error){
        // A cleanup error must not be mistaken for an expected DRM rejection.
        if(error instanceof AggregateError)throw error;
        probe.codes.push(error?.code);return;
      }
      if(probe.session.player.capabilities.errors)probe.session.player.subscribeErrors(error=>probe.codes.push(Number(error.code)));
      // Some engines report the license failure after load() has resolved.
      void probe.session.player.play().catch(error=>{probe.codes.push(error?.code)});
    },clearKeys);
    const expected=await page.evaluate(()=>window.shaka.util.Error.Code.LICENSE_REQUEST_FAILED);
    await expect.poll(()=>page.evaluate(()=>window.deniedDrm.codes),{timeout:20000}).toContain(expected);
    expect(await page.evaluate(()=>window.deniedDrm.licenseRequests)).toBeGreaterThan(0);
    expect(await page.evaluate(()=>window.deniedDrm.rendered)).toBe(0);
    expect(await video.evaluate(el=>el.currentTime)).toBeLessThanOrEqual(.1);
  }finally{
    await page.evaluate(async()=>{
      const probe=window.deniedDrm;
      if(!probe)return;
      document.querySelector('#media').cancelVideoFrameCallback(probe.frame);
      await probe.session?.destroy();
    });
  }
  await expect.poll(()=>video.evaluate(el=>el.mediaKeys===null),{timeout:10000}).toBe(true);
  // Reopen on the exact same element with the authorized configuration.
  try{
    await page.evaluate(async clearKeys=>{
      const {openVideoSource,createShakaSourceFactory}=await import('/src/browser.js');
      const video=document.querySelector('#media');video.muted=true;
      window.reopenedDrm=await openVideoSource('/.test-media/drm/index.mpd',{video,factories:{
        shaka:createShakaSourceFactory(window.shaka.Player,engine=>{
          if(!engine.configure({drm:{clearKeys}}))throw Error('DRM configuration rejected');
        })
      }});
      await window.reopenedDrm.player.play();
    },clearKeys);
    await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:15000}).toBeGreaterThan(.1);
    await expect.poll(()=>page.evaluate(async()=> (await window.reopenedDrm.player.getPlaybackDiagnostics()).totalVideoFrames??0),{timeout:10000}).toBeGreaterThan(0);
  }finally{
    await page.evaluate(async()=>{await window.reopenedDrm?.destroy()});
  }
  await expect.poll(()=>video.evaluate(el=>el.mediaKeys===null),{timeout:10000}).toBe(true);
});
