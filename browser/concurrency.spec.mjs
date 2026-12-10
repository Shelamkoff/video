import {test,expect} from './view-coverage-fixture.mjs';

test('32 simultaneous views coalesce 32000 invalidations, isolate controls and release document listeners',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    document.body.replaceChildren();
    const instances=[];
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    function mount(index){
      const root=document.createElement('div'),video=document.createElement('video');root.style.width='360px';
      video.controls=true;root.append(video);document.body.append(root);
      let currentTime=index,reads=0,plays=0,paused=true;
      const listeners=new Set();
      const emit=()=>{for(const listener of listeners)listener()};
      const provider={getState(){reads++;return {currentTime,duration:120,paused,ended:false,volume:1,muted:false,playbackRate:1}},
        subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){plays++;paused=false;emit()},pause(){paused=true;emit()},
        seek(time){currentTime=time;emit()},setPlaybackRate(){}};
      const player=createVideoPlayer(provider);
      const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,title:'Player '+index});
      return {root,video,player,view,listeners,emit,reads:()=>reads,plays:()=>plays,position(value){currentTime=value},destroy(){view.destroy();player.destroy();root.remove()}};
    }
    const warm=mount(0);await settle();warm.destroy();await settle();
    window.multiView={instances,settle,mount};
  });
  const session=await page.context().newCDPSession(page);
  async function evidence(){
    const {result}=await session.send('Runtime.evaluate',{expression:'document',objectGroup:'multi-view'});
    const listeners=await session.send('DOMDebugger.getEventListeners',{objectId:result.objectId});
    await session.send('Runtime.releaseObjectGroup',{objectGroup:'multi-view'});
    await session.send('HeapProfiler.collectGarbage');
    const memory=await session.send('Memory.getDOMCounters');
    return {pointerdown:listeners.listeners.filter(l=>l.type==='pointerdown').length,memory};
  }
  const baseline=await evidence();
  const result=await page.evaluate(async()=>{
    const {instances,mount,settle}=window.multiView;
    for(let i=0;i<32;i++)instances.push(mount(i));
    await settle();
    const before=instances.map(f=>f.reads());
    const start=performance.now();
    for(let i=0;i<32;i++){
      const f=instances[i];f.position(60+i);
      for(let j=0;j<1000;j++)f.emit();
    }
    await settle();
    const elapsed=performance.now()-start;
    const reads=instances.map((f,i)=>f.reads()-before[i]);
    const positions=instances.map(f=>Number(f.root.querySelector('[data-vp=seek]').value));
    instances[17].root.focus();
    instances[17].root.dispatchEvent(new KeyboardEvent('keydown',{key:'k',bubbles:true}));
    await settle();
    const isolated=instances.every((f,i)=>f.plays()===(i===17?1:0));
    return {reads,positions,isolated,elapsed};
  });
  expect(result.reads).toEqual(Array(32).fill(1));
  expect(result.positions).toEqual(Array.from({length:32},(_,i)=>60+i));
  expect(result.isolated).toBe(true);
  const closed=await evidence();
  expect(closed.pointerdown).toBe(baseline.pointerdown);
  await page.evaluate(async()=>{
    const {instances,settle}=window.multiView;
    // Open disclosures programmatically without sending an outside pointerdown.
    for(const f of instances)f.root.querySelector('[data-vp=settings]').click();
    await settle();
  });
  const opened=await evidence();
  expect(opened.pointerdown).toBe(baseline.pointerdown+32);
  await page.evaluate(async()=>{
    const {instances,settle}=window.multiView;
    document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    await settle();
    if(instances.some(f=>!f.root.querySelector('[data-vp=menu]').hidden))throw Error('An outside disclosure remained open');
    for(const f of instances.splice(0)){
      f.destroy();
      if(f.listeners.size||!f.video.controls||f.root.hasAttribute('role'))throw Error('Resources not restored');
    }
    await settle();
  });
  const after=await evidence();
  expect(after.pointerdown).toBe(baseline.pointerdown);
  expect(after.memory.documents).toBeLessThanOrEqual(baseline.memory.documents+1);
  expect(after.memory.nodes).toBeLessThanOrEqual(baseline.memory.nodes+96);
  expect(after.memory.jsEventListeners).toBeLessThanOrEqual(baseline.memory.jsEventListeners+12);
  const subsequent=[];
  // Repeated batches expose cumulative retention which a single teardown
  // measurement cannot distinguish from browser initialization overhead.
  for(let batch=0;batch<4;batch++){
    await page.evaluate(async()=>{
      const {instances,mount,settle}=window.multiView;
      for(let i=0;i<32;i++)instances.push(mount(i));
      await settle();
      for(const f of instances)f.root.querySelector('[data-vp=settings]').click();
      await settle();
      for(const f of instances.splice(0)){
        f.destroy();
        if(f.listeners.size||!f.video.controls||f.root.hasAttribute('role'))throw Error('Resources not restored');
      }
      await settle();
    });
    const sample=await evidence();
    subsequent.push(sample);
    expect(sample.pointerdown).toBe(baseline.pointerdown);
    expect(sample.memory.jsEventListeners).toBeLessThanOrEqual(baseline.memory.jsEventListeners+12);
    expect(sample.memory.documents).toBeLessThanOrEqual(baseline.memory.documents+1);
    expect(sample.memory.nodes).toBeLessThanOrEqual(baseline.memory.nodes+96);
  }
  expect(subsequent.at(-1).memory.nodes).toBeLessThanOrEqual(after.memory.nodes+32);
  console.log('multi-view evidence',JSON.stringify({views:32,batches:5,invalidations:32000,reads:result.reads.reduce((a,b)=>a+b,0),elapsedMs:result.elapsed,baseline,closed,opened,after,subsequent}));
  await session.detach();
});

test('six native videos play concurrently and stopping one leaves other playback intact',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    document.body.replaceChildren();
    const instances=[];
    for(let i=0;i<6;i++){
      const root=document.createElement('div'),video=document.createElement('video');
      root.style.width='280px';video.muted=true;video.playsInline=true;video.preload='auto';
      root.append(video);document.body.append(root);
      const player=createVideoPlayer(createNativeProvider(video));
      const view=mountVideoView(root,player,{video,title:'Native '+i,autoChapters:false,hideDelay:0});
      instances.push({root,video,player,view});
      await player.loadSource({kind:'native',src:'/test-media/'+(i%2?'bunny':'sintel')+'/trailer.mp4?instance='+i});
    }
    window.nativeMulti=instances;
  });
  const states=()=>page.evaluate(()=>window.nativeMulti.map(({video})=>({ready:video.readyState,time:video.currentTime,paused:video.paused,error:video.error?.code??null})));
  await expect.poll(async()=> (await states()).every(s=>s.ready>=2&&s.error===null),{timeout:15000}).toBe(true);
  await page.evaluate(()=>Promise.all(window.nativeMulti.map(f=>f.player.play())));
  await expect.poll(async()=> (await states()).every(s=>s.time>.1&&!s.paused),{timeout:10000}).toBe(true);
  await page.evaluate(async()=>{
    const [first]=window.nativeMulti;
    await first.player.pause();
    await first.player.seek(7);
  });
  await expect.poll(async()=>{const s=await states();return s[0].paused&&Math.abs(s[0].time-7)<.3&&s.slice(1).every(v=>!v.paused)}).toBe(true);
  const before=await states();
  await page.evaluate(()=>{
    const first=window.nativeMulti.shift();
    first.view.destroy();first.player.destroy();
    first.video.removeAttribute('src');first.video.load();first.root.remove();
  });
  await expect.poll(async()=>{const s=await states();return s.length===5&&s.every((v,i)=>!v.paused&&v.time>before[i+1].time+.1)}).toBe(true);
  await page.evaluate(()=>{
    for(const f of window.nativeMulti.splice(0)){
      f.video.pause();f.view.destroy();f.player.destroy();f.video.removeAttribute('src');f.video.load();f.root.remove();
    }
  });
  await expect(page.locator('.vp-layer')).toHaveCount(0);
});
