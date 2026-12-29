import {test,expect} from '@playwright/test';
import {collectNetworkFailures} from './network-evidence.mjs';

// These are the public examples from the official YouTube IFrame reference
// and Vimeo Player SDK README, not a local fake or a mocked network response.
const youtubeId=process.env.VIDEO_TEST_YOUTUBE_ID||'M7lc1UVf-VE';
if(!/^[A-Za-z0-9_-]{11}$/.test(youtubeId))throw new Error('VIDEO_TEST_YOUTUBE_ID must be an 11-character video ID');
const vimeoURL=process.env.VIDEO_TEST_VIMEO_URL||'https://player.vimeo.com/video/76979871?h=8272103f6e';
const vimeoSource=new URL(vimeoURL);
if(vimeoSource.protocol!=='https:'||!['vimeo.com','www.vimeo.com','player.vimeo.com'].includes(vimeoSource.hostname)||vimeoSource.username||vimeoSource.password||vimeoSource.port)throw new Error('VIDEO_TEST_VIMEO_URL must be a public Vimeo HTTPS video URL');
const sources={
  youtube:'https://www.youtube.com/watch?v='+youtubeId,
  vimeo:vimeoSource.href
};

// Record provider admission separately from SDK events. Error 150 can
// correspond to several restrictions. Never print the full player response.
test.beforeEach(async({page})=>{
  page.on('response',async response=>{
    const url=new URL(response.url());
    if(url.hostname!=='www.youtube.com'||url.pathname!=='/youtubei/v1/player')return;
    const body=await response.json().catch(()=>null);
    const status=body?.playabilityStatus?.status;
    if(typeof status==='string')console.log('YouTube playability',status);
  });
});

// Lifecycle acceptance is independent of permission to play the fixture.
// Keep the full playback test and its direct SDK control as separate gates.
for(const kind of ['youtube','vimeo'])for(const scenario of ['lifecycle','playback']){
  const title=scenario==='playback'?'real '+kind+' iframe readiness, controls, playback and ownership':
    'real '+kind+' iframe readiness, mute and cleanup without playback';
  test(title,async({page})=>{
    const networkFailures=collectNetworkFailures(page);
    try{
      await page.goto('/browser/streaming.html');
      if(kind==='youtube'){
        await page.evaluate(()=>{
          window.youtubeReady=new Promise(resolve=>{
            if(window.YT?.Player){resolve();return}
            window.onYouTubeIframeAPIReady=resolve;
          });
        });
        await page.addScriptTag({url:'https://www.youtube.com/iframe_api'});
        await page.waitForFunction(()=>typeof window.YT?.Player==='function',null,{timeout:20000});
      }else{
        await page.addScriptTag({url:'/node_modules/@vimeo/player/dist/player.js'});
        await page.waitForFunction(()=>typeof window.Vimeo?.Player==='function',null,{timeout:15000});
      }
      await page.evaluate(async({kind,source})=>{
        const {openVideoSource}=await import('/src/browser.js');
        const {createYouTubeSourceFactory,createVimeoSourceFactory}=await import('/src/embeds.js');
        document.body.replaceChildren();
        const container=document.createElement('div');container.id='embed-test';container.style.width='640px';
        const marker=document.createElement('span');marker.id='unrelated';marker.textContent='Owned by application';container.append(marker);
        const play=document.createElement('button');play.textContent='Play via SDK';
        const pause=document.createElement('button');pause.textContent='Pause via SDK';
        document.body.append(container,play,pause);
        const factory=kind==='youtube'?createYouTubeSourceFactory(window.YT.Player,{container,timeoutMs:20000}):createVimeoSourceFactory(window.Vimeo.Player,{container,timeoutMs:20000});
        const session=await openVideoSource(source,{factories:{[kind]:factory}});
        const errors=[],commands=[];
        // Publish the accepted session before further SDK subscriptions so
        // the failure path can still release it if registration throws.
        const record=window.externalTest={session,errors,commands,off:()=>{}};
        record.off=session.player.subscribeErrors(error=>errors.push(error));
        play.addEventListener('click',()=>{session.player.play().then(()=>commands.push('play'),error=>commands.push(String(error)))});
        pause.addEventListener('click',()=>{session.player.pause().then(()=>commands.push('pause'),error=>commands.push(String(error)))});
      },{kind,source:sources[kind]});
      await expect(page.locator('#embed-test iframe')).toHaveCount(1);
      expect(await page.evaluate(()=>window.externalTest.session.player.sourceRevision)).toBe(0);
      const state=()=>page.evaluate(()=>window.externalTest.session.player.getState());
      await page.evaluate(()=>window.externalTest.session.player.setMuted(true));
      await expect.poll(async()=> (await state()).muted,{timeout:10000}).toBe(true);
      if(scenario==='playback'){
        await page.getByRole('button',{name:'Play via SDK'}).click();
        await expect.poll(()=>page.evaluate(async()=>{
          const {errors,commands,session}=window.externalTest;
          if(errors.some(error=>error.fatal===true)||commands.some(command=>command!=='play'))return 'failed';
          return (await session.player.getState()).currentTime>.1?'playing':'waiting';
        }),{timeout:25000}).not.toBe('waiting');
        expect(await page.evaluate(()=>window.externalTest.errors.filter(e=>e.fatal===true))).toEqual([]);
        expect((await state()).currentTime).toBeGreaterThan(.1);
        await expect.poll(async()=> (await state()).duration??0,{timeout:10000}).toBeGreaterThan(1);
        await page.getByRole('button',{name:'Pause via SDK'}).click();
        await expect.poll(async()=> (await state()).paused,{timeout:10000}).toBe(true);
        await page.evaluate(()=>window.externalTest.session.player.seek(1));
        await expect.poll(async()=> (await state()).currentTime,{timeout:10000}).toBeCloseTo(1,0);
        expect(await page.evaluate(()=>window.externalTest.errors.filter(e=>e.fatal===true))).toEqual([]);
        expect(await page.evaluate(()=>window.externalTest.commands)).toEqual(['play','pause']);
      }else{
        expect(await page.evaluate(()=>window.externalTest.errors.filter(e=>e.fatal===true))).toEqual([]);
        expect(await page.evaluate(()=>window.externalTest.commands)).toEqual([]);
      }
      await page.evaluate(async()=>{window.externalTest.off();await window.externalTest.session.destroy()});
      await expect(page.locator('#embed-test iframe')).toHaveCount(0);
      await expect(page.locator('#unrelated')).toHaveText('Owned by application');
      expect(await page.evaluate(()=>window.externalTest.session.player.destroyed)).toBe(true);
      console.log('External SDK smoke verified: '+kind+' / '+scenario);
    }finally{
      const evidence=await page.evaluate(()=>window.externalTest?{errors:window.externalTest.errors,commands:window.externalTest.commands}:null).catch(()=>null);
      console.log('External SDK evidence',JSON.stringify({kind,scenario,networkFailures,evidence}));
      await page.evaluate(async()=>{if(window.externalTest){window.externalTest.off();await window.externalTest.session.destroy()}}).catch(()=>{});
    }
  });
}


// A separate positive-control test uses the same content and SDK without
// loading any library module. A failure here is not evidence that the adapter
// is correct; it isolates a provider/network/content failure independently.
for(const kind of ['youtube','vimeo']){
  test('direct '+kind+' SDK playback baseline without library',async({page})=>{
    const networkFailures=collectNetworkFailures(page);
    try{
      await page.goto('/browser/streaming.html');
      if(kind==='youtube'){
        await page.addScriptTag({url:'https://www.youtube.com/iframe_api'});
        await page.waitForFunction(()=>typeof window.YT?.Player==='function',null,{timeout:20000});
      }else{
        await page.addScriptTag({url:'/node_modules/@vimeo/player/dist/player.js'});
        await page.waitForFunction(()=>typeof window.Vimeo?.Player==='function',null,{timeout:15000});
      }
      await page.evaluate(async({kind,source})=>{
        document.body.replaceChildren();
        const target=document.createElement('div'),button=document.createElement('button');
        target.style.width='640px';button.textContent='Play direct SDK';
        document.body.append(target,button);
        const evidence={errors:[],commands:[],ready:false};
        window.directSDK={engine:null,evidence};
        const fail=error=>evidence.errors.push({name:error?.name??'Error',message:error?.message??String(error)});
        if(kind==='youtube'){
          const engine=new window.YT.Player(target,{
            width:640,height:360,videoId:new URL(source).searchParams.get('v'),
            playerVars:{controls:1,autoplay:0,playsinline:1,origin:location.origin},
            events:{
              onReady(event){event.target.mute();evidence.ready=true},
              onError(event){evidence.errors.push({code:event.data})}
            }
          });
          window.directSDK.engine=engine;
          button.addEventListener('click',()=>{try{engine.playVideo();evidence.commands.push('play')}catch(error){fail(error)}});
        }else{
          const engine=new window.Vimeo.Player(target,{url:source,width:640,autoplay:false,controls:true,responsive:true});
          window.directSDK.engine=engine;
          engine.on('error',fail);
          try{await engine.ready();await engine.setMuted(true);evidence.ready=true}catch(error){fail(error);throw error}
          button.addEventListener('click',()=>{engine.play().then(()=>evidence.commands.push('play'),fail)});
        }
      },{kind,source:sources[kind]});
      await page.waitForFunction(()=>window.directSDK?.evidence.ready||window.directSDK?.evidence.errors.length,null,{timeout:20000});
      expect(await page.evaluate(()=>window.directSDK.evidence.errors)).toEqual([]);
      await expect(page.locator('iframe')).toHaveCount(1);
      await page.getByRole('button',{name:'Play direct SDK'}).click();
      // Stop immediately on an explicit provider error instead of obscuring
      // the real failure behind a generic playback polling timeout.
      await expect.poll(async()=>page.evaluate(async kind=>{
        const {engine,evidence}=window.directSDK;
        if(evidence.errors.length)return 'provider-error';
        const time=await engine.getCurrentTime();
        return time>.1?'playing':'waiting';
      },kind),{timeout:25000}).not.toBe('waiting');
      const evidence=await page.evaluate(()=>window.directSDK.evidence);
      expect(evidence.errors).toEqual([]);
      expect(await page.evaluate(async()=>await window.directSDK.engine.getCurrentTime())).toBeGreaterThan(.1);
    }finally{
      const evidence=await page.evaluate(()=>window.directSDK?.evidence??null).catch(()=>null);
      console.log('Direct SDK baseline evidence',JSON.stringify({kind,networkFailures,evidence}));
      await page.evaluate(async()=>{await window.directSDK?.engine?.destroy()}).catch(()=>{});
    }
  });
}
