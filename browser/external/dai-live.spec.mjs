import {test,expect} from '@playwright/test';

// Public test-only Full-service live inventory, not production publisher tags.
// https://developers.google.com/ad-manager/dynamic-ad-insertion/streams
const samples=[
  {format:'hls',assetKey:'c-rArva4ShKVIAkNfy6HUQ'},
  {format:'dash',assetKey:'PSzZMzAkSXCmlJOWDmRj8Q'}
];

for(const sample of samples)test('official live '+sample.format+' stream plays and reports a completed SDK ad period',async({page})=>{
  test.setTimeout(300000);
  const failures=[];
  page.on('requestfailed',request=>{
    try{if(failures.length<20)failures.push({host:new URL(request.url()).hostname,error:request.failure()?.errorText})}catch{}
  });
  try{
    await page.goto('/browser/streaming.html');
    await page.addScriptTag({url:'https://imasdk.googleapis.com/js/sdkloader/ima3_dai.js'});
    await page.addScriptTag({url:sample.format==='hls'?'/node_modules/hls.js/dist/hls.min.js':'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
    await page.waitForFunction(()=>typeof window.google?.ima?.dai?.api?.StreamManager==='function',null,{timeout:20000});
    await page.evaluate(async({format,assetKey})=>{
      const {openVideoSource}=await import('/src/browser.js');
      const {createImaDaiHlsSourceFactory,createImaDaiShakaSourceFactory}=await import('/src/ads/dai.js');
      if(format==='dash')window.shaka.polyfill.installAll();
      const video=document.querySelector('#media'),surface=document.createElement('div'),ui=document.createElement('div'),button=document.createElement('button');
      surface.style.cssText='position:relative;width:640px;height:360px;background:#111';
      video.style.cssText='width:100%;height:100%';
      ui.style.cssText='position:absolute;inset:0';
      document.body.append(surface,button);surface.append(video,ui);
      video.muted=true;button.textContent='Start live DAI sample';
      const api=window.google.ima.dai.api,controller=new AbortController();
      const evidence={format,mode:null,states:[],error:null,playing:false,streamIdPresent:false,live:null,dvrWindow:null,contentProgress:null,completedAdPeriods:0};
      const data={controller,evidence,session:null,handle:null};
      window.daiLiveTest=data;
      const createFactory=format==='hls'?createImaDaiHlsSourceFactory:createImaDaiShakaSourceFactory;
      const Engine=format==='hls'?window.Hls:window.shaka.Player;
      const factory=createFactory(api,Engine,{
        adUiElement:ui,streamMode:'live',timeoutMs:45000,
        ...(format==='hls'?{hlsConfig:{enableWorker:false}}:{}),
        createRequest(){
          const request=new api.LiveStreamRequest();
          request.assetKey=assetKey;request.networkCode='21775744923';request.format=format;
          return request;
        },
        onSession(handle){data.handle=handle},
        onState(state){
          evidence.mode=state.streamMode;evidence.streamIdPresent=!!state.streamId;
          const previous=evidence.states.at(-1)?.phase;
          if(previous!==state.phase){
            if(previous==='ad'&&state.phase==='stream')evidence.completedAdPeriods++;
            evidence.states.push({phase:state.phase,time:video.currentTime});
          }
        },
        onError(error){evidence.error={name:error?.name,message:String(error?.message??error).slice(0,500)}}
      });
      button.addEventListener('click',async()=>{
        try{
          data.session=await openVideoSource({kind:'dai',src:'official-live-test-'+format},{video,factories:{dai:factory},signal:controller.signal});
          data.session.player.subscribeErrors(error=>{if(error.fatal===true)evidence.error={name:error.provider,message:error.message.slice(0,500)}});
          await data.session.player.play();evidence.playing=true;
        }catch(error){evidence.error={name:error?.name,message:String(error?.message??error).slice(0,500)}}
      },{once:true});
    },sample);
    await page.getByRole('button',{name:'Start live DAI sample'}).click();
    await page.waitForFunction(()=>window.daiLiveTest.evidence.playing||window.daiLiveTest.evidence.error,null,{timeout:60000});
    expect(await page.evaluate(()=>window.daiLiveTest.evidence.error)).toBeNull();
    const initial=await page.locator('#media').evaluate(el=>el.currentTime);
    await expect.poll(()=>page.locator('#media').evaluate(el=>el.currentTime),{timeout:20000}).toBeGreaterThan(initial+.2);
    const observed=await page.evaluate(async()=>{
      const t=window.daiLiveTest,p=t.session.player,state=await p.getState(),timeline=await p.getTimeline(),handle=t.handle;
      const time=document.querySelector('#media').currentTime,mapped=handle.toContentTime(time);
      t.evidence.live=state.live;t.evidence.dvrWindow=timeline.seekable;
      return {live:state.live,mode:handle.getState().streamMode,seek:p.capabilities.seek,goLive:p.capabilities.goLive,rate:p.capabilities.playbackRate,
        nativeControls:document.querySelector('#media').controls,mappingError:mapped===null?null:Math.abs(mapped-time),ranges:timeline.seekable};
    });
    expect(observed).toMatchObject({live:true,mode:'live',seek:false,goLive:false,rate:false,nativeControls:false,mappingError:0});
    expect(observed.ranges.length).toBeGreaterThan(0);
    expect(observed.ranges.every(([start,end])=>Number.isFinite(start)&&Number.isFinite(end)&&end>start)).toBe(true);
    // Live inventory is scheduled externally. Never fabricate events, seek
    // into an ad or claim a pass from manifest acceptance alone.
    await page.waitForFunction(()=>{
      const e=window.daiLiveTest.evidence;
      return e.error||e.completedAdPeriods>0;
    },null,{timeout:180000});
    expect(await page.evaluate(()=>window.daiLiveTest.evidence.error)).toBeNull();
    const after=await page.evaluate(()=>{
      const t=window.daiLiveTest;
      return t.evidence.states.findLast(entry=>entry.phase==='stream').time;
    });
    await expect.poll(()=>page.evaluate(()=>{
      const t=window.daiLiveTest;
      return t.handle.getState().phase==='stream'?document.querySelector('#media').currentTime:0;
    }),{timeout:20000}).toBeGreaterThan(after+.1);
    await page.evaluate(async()=>{
      const t=window.daiLiveTest;
      t.evidence.contentProgress=document.querySelector('#media').currentTime;
      await t.session.destroy();
    });
    expect(await page.evaluate(()=>window.daiLiveTest.handle.getState().phase)).toBe('disposed');
  }finally{
    const evidence=await page.evaluate(()=>window.daiLiveTest?.evidence??null).catch(()=>null);
    console.log('DAI live SDK evidence',JSON.stringify({evidence,failures}));
    await page.evaluate(async()=>{
      const t=window.daiLiveTest;if(!t)return;
      t.controller.abort();await t.session?.destroy();
    }).catch(()=>{});
  }
});
