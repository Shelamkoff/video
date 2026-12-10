import {test,expect} from '@playwright/test';

// Keep layout and load order fixed. Only URL identity and ownership vary.
// A different query string selects exactly the same bytes on the test server.
for(const mode of ['native','view'])for(const identity of ['same-url','same-bytes','different-file']){
  test('concurrent HTTP media URL identity: '+mode+' / '+identity,async({page},testInfo)=>{
    const probe=mode+'-'+identity+'-'+testInfo.repeatEachIndex;
    await page.goto('/browser/streaming.html');
    await page.addStyleTag({url:'/src/styles.css'});
    await page.addStyleTag({url:'/demo.css'});
    await page.evaluate(async({mode,identity,probe})=>{
      document.body.replaceChildren();
      const host=document.createElement('section');host.className='demo';
      host.style.width='640px';document.body.append(host);
      let createVideoPlayer,createNativeProvider,mountVideoView;
      if(mode==='view'){
        ({createVideoPlayer}=await import('/src/index.js'));
        ({createNativeProvider}=await import('/src/native.js'));
        ({mountVideoView}=await import('/src/view.js'));
      }
      const primary='/test-media/sintel/trailer.mp4?probe='+probe+'-a';
      const secondary=identity==='same-url'?primary:identity==='same-bytes'?
        '/test-media/sintel/trailer.mp4?probe='+probe+'-b':
        '/test-media/bunny/trailer.mp4?probe='+probe+'-b';
      const entries=[],events=[];
      function add(id,src){
        const root=document.createElement('div'),video=document.createElement('video');
        root.id=id;root.className='vp-player';video.id=id+'-media';
        video.muted=true;video.playsInline=true;video.preload='metadata';video.controls=true;
        const entry={id,root,video,player:null,view:null};entries.push(entry);
        for(const name of ['loadstart','emptied','durationchange','loadedmetadata','loadeddata','canplay','suspend','error']){
          video.addEventListener(name,event=>events.push({id,event:event.type,duration:String(video.duration),
            readyState:video.readyState,networkState:video.networkState,time:performance.now()}));
        }
        video.src=src;root.append(video);host.append(root);
        if(mode==='view'){
          entry.player=createVideoPlayer(createNativeProvider(video));
          entry.view=mountVideoView(root,entry.player,{video,autoChapters:false,previewSource:video.src});
        }else{
          const layer=document.createElement('div');layer.className='vp-layer';
          layer.innerHTML='<div class="vp-bottom"><div class="vp-timeline"><div class="vp-track"><div class="vp-preview" hidden><video muted playsinline preload="none" hidden></video></div></div></div></div>';
          root.append(layer);video.controls=false;
        }
      }
      function snapshot(){
        return {events:[...events],entries:entries.map(({id,video,root})=>({id,src:video.currentSrc,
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
    },{mode,identity,probe});
    let stage='primary',passed=false;
    try{
      await page.evaluate(()=>window.mediaUrlIsolation.addPrimary());
      const first=page.locator('#probe-primary-media');
      await expect.poll(()=>first.evaluate(video=>video.duration),{timeout:10000}).toBeGreaterThan(6);
      if(mode==='view')await expect(page.locator('#probe-primary').getByRole('slider',{name:'Seek'})).toBeEnabled();
      stage='secondary';
      await page.evaluate(()=>window.mediaUrlIsolation.addSecondary());
      const second=page.locator('#probe-secondary-media');
      await expect.poll(()=>second.evaluate(video=>video.duration),{timeout:10000}).toBeGreaterThan(6);
      if(mode==='view')await expect(page.locator('#probe-secondary').getByRole('slider',{name:'Seek'})).toBeEnabled();
      stage='primary-after-secondary';
      await expect.poll(()=>first.evaluate(video=>video.duration)).toBeGreaterThan(6);
      passed=true;
    }finally{
      try{
        const snapshot=await page.evaluate(()=>window.mediaUrlIsolation.snapshot());
        console.log('media-url-isolation '+JSON.stringify({probe,mode,identity,stage,passed,...snapshot}));
        await testInfo.attach('media-url-evidence',{body:JSON.stringify({probe,mode,identity,stage,passed,...snapshot}),contentType:'application/json'});
      }finally{await page.evaluate(()=>window.mediaUrlIsolation.destroy())}
    }
  });
}
