import {test,expect} from '@playwright/test';

// Keep layout and load order fixed. Only URL identity and ownership vary.
// A different query string selects exactly the same bytes on the test server.
const cases=[];
for(const mode of ['native','view'])for(const identity of ['same-url','same-bytes','different-file']){
  cases.push({mode,identity,gate:null,label:'concurrent HTTP media URL identity: '+mode+' / '+identity});
}
// Preserve the original URL comparison, then isolate the early observations
// with exactly the same view and source in all four experimental variants.
for(const gate of ['none','state','timeline','both']){
  cases.push({mode:'view',identity:'same-url',gate,label:'concurrent HTTP media metadata observation: '+gate});
}
for(const {mode,identity,gate,label} of cases){
  test(label,async({page},testInfo)=>{
    const probe=(gate===null?mode+'-'+identity:'metadata-'+gate)+'-'+testInfo.repeatEachIndex;
    await page.goto('/browser/streaming.html');
    await page.addStyleTag({url:'/src/styles.css'});
    await page.addStyleTag({url:'/demo.css'});
    await page.evaluate(async({mode,identity,probe,gate})=>{
      document.body.replaceChildren();
      const host=document.createElement('section');host.className='demo';
      host.style.width='640px';document.body.append(host);
      let createVideoPlayer,createNativeProvider,mountVideoView;
      if(mode==='view'){
        ({createVideoPlayer}=await import('/src/index.js'));
        ({createNativeProvider}=await import('/src/native.js'));
        ({mountVideoView}=await import('/src/view.js'));
      }
      const observe=gate===null?null:(await import('/browser/diagnostic-media-observation.mjs')).observeMetadataReads;
      const primary='/test-media/sintel/trailer.mp4?probe='+probe+'-a';
      const secondary=identity==='same-url'?primary:identity==='same-bytes'?
        '/test-media/sintel/trailer.mp4?probe='+probe+'-b':
        '/test-media/bunny/trailer.mp4?probe='+probe+'-b';
      const entries=[],events=[];
      function add(id,src){
        const root=document.createElement('div'),video=document.createElement('video');
        root.id=id;root.className='vp-player';video.id=id+'-media';
        video.muted=true;video.playsInline=true;video.preload='metadata';video.controls=true;
        const entry={id,root,video,player:null,view:null,reads:null};entries.push(entry);
        for(const name of ['loadstart','emptied','durationchange','loadedmetadata','loadeddata','canplay','suspend','error']){
          video.addEventListener(name,event=>{
            if(gate===null){
              events.push({id,event:event.type,duration:String(video.duration),readyState:video.readyState,
                networkState:video.networkState,time:performance.now()});
              return;
            }
            const readyState=video.readyState;
            // In the metadata experiment, the diagnostics themselves must
            // not query duration before the native metadata is available.
            events.push({id,event:event.type,duration:readyState===0?null:String(video.duration),
              readyState,networkState:video.networkState,time:performance.now()});
          });
        }
        video.src=src;root.append(video);host.append(root);
        if(mode==='view'){
          const provider=createNativeProvider(video);
          const observation=observe?.(provider,video,gate);
          entry.reads=observation?.reads??null;
          entry.player=createVideoPlayer(observation?.observed??provider);
          entry.view=mountVideoView(root,entry.player,{video,autoChapters:false,previewSource:video.src});
        }else{
          const layer=document.createElement('div');layer.className='vp-layer';
          layer.innerHTML='<div class="vp-bottom"><div class="vp-timeline"><div class="vp-track"><div class="vp-preview" hidden><video muted playsinline preload="none" hidden></video></div></div></div></div>';
          root.append(layer);video.controls=false;
        }
      }
      function snapshot(){
        return {events:[...events],entries:entries.map(({id,video,root,reads})=>({id,src:video.currentSrc,reads,
          duration:String(video.duration),readyState:video.readyState,networkState:video.networkState,
          error:video.error?.code??null,seekable:Array.from({length:video.seekable.length},(_,i)=>[video.seekable.start(i),video.seekable.end(i)]),
          seekDisabled:root.querySelector('[data-vp=seek]')?.disabled??null}))};
      }
      function destroy(){
        const failures=[],cleanup=fn=>{try{fn()}catch(error){failures.push(error)}};
        for(const entry of entries.splice(0).reverse()){
          cleanup(()=>entry.view?.destroy());cleanup(()=>entry.player?.destroy());
          cleanup(()=>entry.video.pause());cleanup(()=>entry.video.removeAttribute('src'));
          cleanup(()=>entry.video.load());cleanup(()=>entry.root.remove());
        }
        host.remove();
        if(failures.length)throw new AggregateError(failures,'Media URL diagnostic cleanup failed');
      }
      window.mediaUrlIsolation={addPrimary:()=>add('probe-primary',primary),addSecondary:()=>add('probe-secondary',secondary),snapshot,destroy};
    },{mode,identity,probe,gate});
    const duration=locator=>locator.evaluate((video,metadataOnly)=>metadataOnly&&video.readyState===0?NaN:video.duration,gate!==null);
    let stage='primary',passed=false;
    try{
      await page.evaluate(()=>window.mediaUrlIsolation.addPrimary());
      const first=page.locator('#probe-primary-media');
      await expect.poll(()=>duration(first),{timeout:10000}).toBeGreaterThan(6);
      if(mode==='view')await expect(page.locator('#probe-primary').getByRole('slider',{name:'Seek'})).toBeEnabled();
      stage='secondary';
      await page.evaluate(()=>window.mediaUrlIsolation.addSecondary());
      const second=page.locator('#probe-secondary-media');
      await expect.poll(()=>duration(second),{timeout:10000}).toBeGreaterThan(6);
      if(mode==='view')await expect(page.locator('#probe-secondary').getByRole('slider',{name:'Seek'})).toBeEnabled();
      stage='primary-after-secondary';
      await expect.poll(()=>duration(first)).toBeGreaterThan(6);
      if(gate!==null){
        stage='gate-exposure';
        const {entries}=await page.evaluate(()=>window.mediaUrlIsolation.snapshot());
        for(const entry of entries){
          for(const key of ['state','timeline']){
            const count=entry.reads[key];
            // Do not mistake a run with no pre-metadata observations for
            // evidence that suppressing them changed the result.
            expect(count.early).toBeGreaterThan(0);
            expect(count.suppressed).toBe(gate===key||gate==='both'?count.early:0);
            expect(count.delegated).toBeGreaterThan(0);
          }
        }
      }
      passed=true;
    }finally{
      try{
        const snapshot=await page.evaluate(()=>window.mediaUrlIsolation.snapshot());
        console.log('media-url-isolation '+JSON.stringify({probe,mode,identity,gate,stage,passed,...snapshot}));
        await testInfo.attach('media-url-evidence',{body:JSON.stringify({probe,mode,identity,gate,stage,passed,...snapshot}),contentType:'application/json'});
      }finally{await page.evaluate(()=>window.mediaUrlIsolation.destroy())}
    }
  });
}
