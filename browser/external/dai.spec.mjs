import {test,expect} from '@playwright/test';

// Google's public test inventory (full-service HLS VOD).
// https://developers.google.com/ad-manager/dynamic-ad-insertion/streams
for(const format of ['hls','dash'])test('real DAI SDK opens, plays and seeks through official '+format.toUpperCase()+' VOD sample',async({page})=>{
  test.setTimeout(240000);
  const failures=[];
  page.on('requestfailed',request=>{
    try{const host=new URL(request.url()).hostname;
      if(failures.length<20)failures.push({host,error:request.failure()?.errorText});
    }catch{}
  });
  try{
    await page.goto('/browser/streaming.html');
    await page.addScriptTag({url:'https://imasdk.googleapis.com/js/sdkloader/ima3_dai.js'});
    if(format==='hls')await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
    else await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
    await page.waitForFunction(()=>typeof window.google?.ima?.dai?.api?.StreamManager==='function',null,{timeout:20000});
    await page.evaluate(async format=>{
      const {openVideoSource}=await import('/src/browser.js');
      const {createImaDaiHlsSourceFactory,createImaDaiShakaSourceFactory,createImaDaiContentCoordinates}=await import('/src/ads/dai.js');
      if(format==='dash')window.shaka.polyfill.installAll();
      const wrapper=document.createElement('div'),ui=document.createElement('div'),button=document.createElement('button');
      const video=document.querySelector('#media');
      wrapper.style.cssText='position:relative;width:640px;height:360px;background:#111';
      video.style.cssText='width:100%;height:100%';
      ui.style.cssText='position:absolute;inset:0';
      document.body.append(wrapper,button);wrapper.append(video,ui);
      video.muted=true;button.textContent='Start DAI sample';
      const api=window.google.ima.dai.api;
      const controller=new AbortController();
      const evidence={format,phase:null,states:[],error:null,streamIdPresent:false,playing:false,contentTime:null};
      const data={controller,evidence,session:null,handle:null};
      window.daiTest=data;
      const createFactory=format==='hls'?createImaDaiHlsSourceFactory:createImaDaiShakaSourceFactory;
      const engine=format==='hls'?window.Hls:window.shaka.Player;
      const factory=createFactory(api,engine,{
        adUiElement:ui,timeoutMs:45000,enableVodSeeking:true,
        ...(format==='hls'?{hlsConfig:{enableWorker:false}}:{}),
        createRequest(){
          const request=new api.VODStreamRequest();
          request.contentSourceId=format==='hls'?'2548831':'2559737';
          request.videoId=format==='hls'?'tears-of-steel':'tos-dash';request.networkCode='21775744923';
          request.format=format;
          return request;
        },
        onSession(handle){data.handle=handle},
        onState(state){
          evidence.phase=state.phase;evidence.streamIdPresent=!!state.streamId;
          if(evidence.states.at(-1)!==state.phase)evidence.states.push(state.phase);
        },
        onError(error){evidence.error={name:error?.name,message:String(error?.message??error).slice(0,500)}}
      });
      button.addEventListener('click',async()=>{
        try{
          data.session=await openVideoSource({kind:'dai',src:'official-test-vod'},{video,factories:{dai:factory},signal:controller.signal});
          data.session.player.subscribeErrors(error=>{if(error.fatal===true)evidence.error={name:error.provider,message:error.message.slice(0,500)}});
          data.coordinates=createImaDaiContentCoordinates(data.session.player,data.handle);
          await data.session.player.play();evidence.playing=true;
        }catch(error){evidence.error={name:error?.name,message:String(error?.message??error).slice(0,500)}}
      },{once:true});
    },format);
    await page.getByRole('button',{name:'Start DAI sample'}).click();
    await page.waitForFunction(()=>window.daiTest.evidence.playing||window.daiTest.evidence.error,null,{timeout:60000});
    expect(await page.evaluate(()=>window.daiTest.evidence.error)).toBeNull();
    await expect.poll(()=>page.locator('#media').evaluate(el=>el.currentTime),{timeout:30000}).toBeGreaterThan(.1);
    expect(await page.evaluate(()=>window.daiTest.session.player.capabilities.seek)).toBe(true);
    await page.waitForFunction(()=>window.daiTest.evidence.states.includes('ad')||window.daiTest.evidence.error,null,{timeout:75000});
    expect(await page.evaluate(()=>window.daiTest.evidence.error)).toBeNull();
    expect(await page.evaluate(()=>window.daiTest.evidence.states)).toContain('ad');
    const mapped=await page.evaluate(()=>{
      const t=window.daiTest;
      return t.evidence.contentTime=t.handle.toContentTime(document.querySelector('#media').currentTime);
    });
    expect(mapped).not.toBeNull();expect(mapped).toBeGreaterThanOrEqual(0);
    // Do not mistake an observed preroll start for successful content playback.
    await page.waitForFunction(()=>{
      const {evidence}=window.daiTest;
      const ad=evidence.states.indexOf('ad');
      return evidence.error||(ad>=0&&evidence.states.slice(ad+1).includes('stream'));
    },null,{timeout:90000});
    expect(await page.evaluate(()=>window.daiTest.evidence.error)).toBeNull();
    await expect.poll(()=>page.evaluate(()=>{
      const t=window.daiTest;
      if(t.evidence.phase!=='stream')return 0;
      return t.handle.toContentTime(document.querySelector('#media').currentTime)??0;
    }),{timeout:20000}).toBeGreaterThan(.1);
    await page.evaluate(()=>{
      const t=window.daiTest;
      t.evidence.contentTime=t.handle.toContentTime(document.querySelector('#media').currentTime);
    });
    // The sample contains SDK-owned cuepoints. Verify content mapping and
    // an ordinary seek after the completed preroll, not a raw DOM seek.
    await page.waitForFunction(()=>window.daiTest.handle.getState().seek?.ready,null,{timeout:10000});
    // The projected state comes from the real SDK, not a local ad-duration estimate.
    await expect.poll(()=>page.evaluate(async()=>{
      const t=window.daiTest,raw=await t.session.player.getState();
      const content=t.coordinates.project(raw);
      if(!content)return false;
      t.evidence.projected={streamDuration:raw.duration,duration:content.duration,position:content.currentTime};
      return content.duration>0&&content.duration<=raw.duration&&content.currentTime===t.handle.toContentTime(raw.currentTime);
    }),{timeout:15000}).toBe(true);
    const sought=await page.evaluate(async()=>{
      const t=window.daiTest,video=document.querySelector('#media');
      const cuePoints=t.handle.getState().seek.cuePoints;
      t.evidence.cuePoints=cuePoints.map(point=>({start:point.start,end:point.end,played:point.played}));
      await t.session.player.pause();
      const target=t.coordinates.resolveSeek(2,await t.session.player.getState());
      if(target===null)throw Error('Confirmed content seek unavailable');
      await t.session.player.seek(target);
      return {target,pending:t.handle.getState().seek.pending};
    });
    expect(sought.pending).toBe(false);
    await expect.poll(()=>page.locator('#media').evaluate(el=>el.currentTime),{timeout:10000}).toBeCloseTo(sought.target,0);
    await expect.poll(()=>page.locator('#media').evaluate(el=>el.seeking),{timeout:10000}).toBe(false);
    // Verify two upcoming HLS mid-rolls and one DASH mid-roll. The
    // requested destination must not bypass the SDK-owned advertising.
    const redirected=await page.evaluate(async format=>{
      const t=window.daiTest,video=document.querySelector('#media');
      const points=t.handle.getState().seek.cuePoints.filter(point=>!point.played&&point.start>video.currentTime);
      const count=format==='hls'?2:1;
      if(points.length<count)throw Error('Sample no longer has the required upcoming ad breaks');
      const [first,second]=points.slice(0,count),target=(second??first).end+2;
      t.evidence.snapback={first:first.start,second:second?.start??null,target,observed:[]};
      t.observeSnapback=()=>{
        const state=t.handle.getState(),seek=state.seek;
        const entry={phase:state.phase,pending:seek.pending,break:seek.break?.start??null};
        const observations=t.evidence.snapback.observed;
        if(JSON.stringify(observations.at(-1))!==JSON.stringify(entry))observations.push(entry);
      };
      t.stopSnapback=t.session.player.subscribe(t.observeSnapback);
      await t.session.player.seek(target);
      return {first:first.start,second:second?.start??null,target,break:t.handle.getState().seek.break?.start,paused:video.paused};
    },format);
    expect(redirected.break).toBe(redirected.first);
    expect(redirected.paused).toBe(true);
    await expect.poll(()=>page.locator('#media').evaluate(el=>el.currentTime),{timeout:10000}).toBeCloseTo(redirected.first,0);
    await expect.poll(()=>page.locator('#media').evaluate(el=>el.seeking),{timeout:15000}).toBe(false);
    await page.evaluate(()=>window.daiTest.session.player.play());
    await page.waitForFunction(()=>window.daiTest.evidence.snapback.observed.some(entry=>entry.phase==='ad'&&entry.break===window.daiTest.evidence.snapback.first),null,{timeout:30000});
    if(format==='hls')await page.waitForFunction(()=>window.daiTest.evidence.snapback.observed.some(entry=>entry.phase==='ad'&&entry.break===window.daiTest.evidence.snapback.second),null,{timeout:60000});
    await page.waitForFunction(()=>{
      const t=window.daiTest;
      return !t.handle.getState().seek.pending&&t.handle.getState().phase==='stream'&&
        document.querySelector('#media').currentTime>=t.evidence.snapback.target-.5;
    },null,{timeout:60000});
    expect(await page.evaluate(()=>window.daiTest.evidence.error)).toBeNull();
    await page.evaluate(()=>window.daiTest.stopSnapback());
    await page.evaluate(()=>window.daiTest.session.destroy());
    expect(await page.evaluate(()=>window.daiTest.handle.getState().phase)).toBe('disposed');
  }finally{
    const evidence=await page.evaluate(()=>window.daiTest?.evidence??null).catch(()=>null);
    console.log('DAI SDK evidence',JSON.stringify({evidence,failures}));
    await page.evaluate(async()=>{
      const t=window.daiTest;if(!t)return;
      t.controller.abort();await t.session?.destroy();
    }).catch(()=>{});
  }
});
