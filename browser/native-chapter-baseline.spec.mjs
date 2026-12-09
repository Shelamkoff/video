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
