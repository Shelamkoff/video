import {test,expect} from '@playwright/test';

test('native matching layout and hidden preview surfaces preserve HTTP chapter video metadata without the library',async({page})=>{
  // No demo bootstrap, provider, view or chapter adapter runs in this document.
  // Keep the actual media, CSS, layout, track and hidden preview structure
  // comparable to the failing integration case.
  await page.goto('/browser/native-chapter-baseline.html');
  const first=page.locator('#media');
  await expect.poll(()=>first.evaluate(video=>video.duration),{timeout:10000}).toBeGreaterThan(6);
  await page.evaluate(()=>{
    document.querySelector('#primary .vp-preview video').load();
    const root=document.createElement('div'),video=document.createElement('video'),track=document.createElement('track');
    root.id='native-baseline';video.id='native-baseline-video';
    const observations=[];
    const record=event=>{
      observations.push({event:event.type,duration:String(video.duration),readyState:video.readyState,
        networkState:video.networkState,trackReady:track.readyState});
    };
    for(const name of ['loadstart','emptied','durationchange','loadedmetadata','loadeddata','canplay','error','suspend'])video.addEventListener(name,record);
    for(const name of ['load','error'])track.addEventListener(name,record);
    video.src=document.querySelector('#media').src;
    track.kind='chapters';track.srclang='en';track.src='/.test-media/native-chapters.vtt';
    video.append(track);root.append(video);document.querySelector('.demo').append(root);
    root.classList.add('vp-player');
    const layer=document.createElement('div');layer.className='vp-layer';
    layer.innerHTML='<div class="vp-bottom"><div class="vp-timeline"><div class="vp-track"><div class="vp-preview" hidden><video muted playsinline preload="none" hidden></video></div></div></div></div>';
    root.append(layer);video.controls=false;track.track.mode='hidden';
    window.nativeBaseline={video,track,observations};
  });
  const second=page.locator('#native-baseline-video');
  try{
    await expect.poll(()=>second.evaluate(video=>video.duration),{timeout:15000}).toBeGreaterThan(6);
    await expect.poll(()=>second.evaluate(video=>video.querySelector('track').readyState)).toBe(2);
    expect(await second.evaluate(video=>Array.from(video.textTracks[0].cues??[],cue=>({start:cue.startTime,end:cue.endTime,text:cue.text})))).toEqual([
      {start:0,end:6,text:'Opening'},{start:6,end:12,text:'Finale'}
    ]);
    await expect.poll(()=>first.evaluate(video=>video.duration)).toBeGreaterThan(6);
  }catch(error){
    const evidence=await page.evaluate(()=>{
      const {observations}=window.nativeBaseline;
      return {observations,videos:Array.from(document.querySelectorAll('video'),video=>({
        id:video.id,src:video.currentSrc,duration:String(video.duration),readyState:video.readyState,
        networkState:video.networkState,error:video.error?.code??null,
        seekable:Array.from({length:video.seekable.length},(_,i)=>[video.seekable.start(i),video.seekable.end(i)]),
        trackReady:video.querySelector('track')?.readyState??null,
        cues:Array.from(video.textTracks[0]?.cues??[],cue=>cue.text)
      }))};
    }).catch(()=>null);
    console.log('Matching layout native chapter evidence',JSON.stringify(evidence));throw error;
  }finally{
    await page.evaluate(()=>{
      for(const video of document.querySelectorAll('video')){
        video.pause();video.removeAttribute('src');video.load();
      }
    });
  }
});

for(const mode of ['native','provider','managed']){
  test('native chapter isolation on demo surface: '+mode,async({page})=>{
    await page.goto('/');
    await expect(page.getByRole('slider',{name:'Seek'})).toBeEnabled({timeout:15000});
    await page.evaluate(async mode=>{
      const root=document.createElement('div'),video=document.createElement('video'),track=document.createElement('track');
      root.id='isolated-chapters';video.id='isolated-chapters-video';
      const source=document.querySelector('#media').src,observations=[];
      const record=event=>observations.push({event:event.type,duration:String(video.duration),readyState:video.readyState,networkState:video.networkState});
      for(const event of ['loadstart','emptied','durationchange','loadedmetadata','loadeddata','canplay','suspend','error'])video.addEventListener(event,record);
      track.kind='chapters';track.srclang='en';track.src='/.test-media/native-chapters.vtt';
      if(mode!=='managed')video.src=source;
      video.append(track);root.append(video);document.querySelector('.demo').append(root);
      let player,view,stop=()=>{},stopChapters=()=>{},latest=null,reads=0,frame=null,disposed=false;
      window.isolatedChapters={video,track,observations,get reads(){return reads},get latest(){return latest},
        destroy(){
          disposed=true;if(frame!==null)cancelAnimationFrame(frame);
          stop();stopChapters();view?.destroy();player?.destroy();
          video.pause();video.removeAttribute('src');video.load();root.remove();
        }};
      if(mode==='native'){
        // Match the exact host document rather than compare against a
        // standalone page with a different number of media surfaces.
        root.classList.add('vp-player');
        video.controls=false;track.track.mode='hidden';
      }else{
        const {createVideoPlayer}=await import('/src/index.js');
        const {createNativeProvider}=await import('/src/native.js');
        player=createVideoPlayer(createNativeProvider(video));
        if(mode==='provider'){
          const {observeNativeChapters}=await import('/src/chapters.js');
          root.classList.add('vp-player');video.controls=false;
          stopChapters=observeNativeChapters(video,()=>{},{language:'en'});
          const read=async()=>{
            if(disposed)return;
            reads++;
            latest=await Promise.all([player.getState(),player.getTimeline(),player.getDisplayState()]);
          };
          stop=player.subscribe(()=>{
            if(disposed||frame!==null)return;
            frame=requestAnimationFrame(()=>{frame=null;void read()});
          });
          await read();
        }else{
          const {mountVideoView}=await import('/src/view.js');
          view=mountVideoView(root,player,{video,chapterLanguage:'en'});
          // Mount the complete view first, then admit exactly one source.
          // This is a distinct lifecycle contract, not a retry of the
          // existing mount-during-load acceptance test.
          await player.loadSource({kind:'native',src:source});
        }
      }
    },mode);
    const second=page.locator('#isolated-chapters-video');
    try{
      await expect.poll(()=>second.evaluate(video=>video.duration),{timeout:15000}).toBeGreaterThan(6);
      await expect.poll(()=>second.evaluate(video=>video.querySelector('track').readyState)).toBe(2);
      expect(await second.evaluate(video=>Array.from(video.textTracks[0].cues??[],cue=>({start:cue.startTime,end:cue.endTime,text:cue.text})))).toEqual([
        {start:0,end:6,text:'Opening'},{start:6,end:12,text:'Finale'}
      ]);
      if(mode==='provider'){
        await expect.poll(()=>page.evaluate(()=>window.isolatedChapters.latest?.[0]?.duration??0)).toBeGreaterThan(6);
        expect(await page.evaluate(()=>window.isolatedChapters.reads)).toBeGreaterThan(0);
      }else if(mode==='managed'){
        await expect(page.locator('#isolated-chapters .vp-markers span')).toHaveCount(1,{timeout:15000});
      }
    }catch(error){
      const evidence=await page.evaluate(()=>{
        const {video,track,observations,reads,latest}=window.isolatedChapters;
        return {observations,reads,latest,src:video.currentSrc,duration:String(video.duration),
          readyState:video.readyState,networkState:video.networkState,error:video.error?.code??null,
          trackReady:track.readyState,cues:Array.from(track.track.cues??[],cue=>cue.text),
          seekable:Array.from({length:video.seekable.length},(_,i)=>[video.seekable.start(i),video.seekable.end(i)])};
      }).catch(()=>null);
      console.log('Demo chapter isolation evidence',mode,JSON.stringify(evidence));throw error;
    }finally{
      await page.evaluate(()=>window.isolatedChapters.destroy());
    }
  });
}
