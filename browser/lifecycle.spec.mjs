import {test,expect} from '@playwright/test';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import {inspectHeapRetainers} from '../scripts/heap-retainers.mjs';

test('100 repeated native view mounts restore DOM, listeners and bounded retained DOM counters',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const video=document.querySelector('#media');
    const root=document.createElement('div');root.id='lifecycle-root';
    video.replaceWith(root);root.append(video);
    video.controls=true;
    const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:root}));
    window.lifecycle={player,video,root,mountVideoView};
  });
  const session=await page.context().newCDPSession(page);
  async function cycle(count){
    await page.evaluate(async count=>{
      const {player,video,root,mountVideoView}=window.lifecycle;
      for(let i=0;i<count;i++){
        const view=mountVideoView(root,player,{video,title:'Cycle '+i,chapters:[{start:0,title:'Start'}]});
        if(root.querySelectorAll('.vp-layer').length!==1||video.controls)throw Error('Mount ownership violated');
        await Promise.resolve();
        view.destroy();
        if(root.querySelector('.vp-layer')||!video.controls||root.hasAttribute('tabindex')||root.classList.contains('vp-player'))throw Error('DOM not restored');
      }
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },count);
  }
  async function evidence(){
    const listeners={};
    const targets={window:'window',document:'document',video:'window.lifecycle.video',root:'window.lifecycle.root',tracks:'window.lifecycle.video.textTracks'};
    for(const [name,expression] of Object.entries(targets)){
      const {result}=await session.send('Runtime.evaluate',{expression,objectGroup:'lifecycle',returnByValue:false});
      if(!result.objectId)throw Error('Missing CDP object '+name);
      const response=await session.send('DOMDebugger.getEventListeners',{objectId:result.objectId});
      listeners[name]=response.listeners.map(listener=>listener.type).sort();
    }
    await session.send('Runtime.releaseObjectGroup',{objectGroup:'lifecycle'});
    await session.send('HeapProfiler.collectGarbage');
    const memory=await session.send('Memory.getDOMCounters');
    return {listeners,memory};
  }
  // Warm up module loading and browser control state before the baseline.
  await cycle(2);
  const before=await evidence();
  await cycle(50);
  const first=await evidence();
  await cycle(50);
  const second=await evidence();
  console.log('lifecycle DOM counters',JSON.stringify({before:before.memory,first:first.memory,second:second.memory}));
  expect(first.listeners).toEqual(before.listeners);
  expect(second.listeners).toEqual(before.listeners);
  expect(second.memory.documents).toBeLessThanOrEqual(before.memory.documents+1);
  expect(second.memory.nodes).toBeLessThanOrEqual(before.memory.nodes+64);
  expect(second.memory.nodes).toBeLessThanOrEqual(first.memory.nodes+32);
  expect(second.memory.jsEventListeners).toBeLessThanOrEqual(before.memory.jsEventListeners+8);
  await page.evaluate(()=>window.lifecycle.player.destroy());
  await session.detach();
});


// This is additional evidence, not a second attempt at any acceptance gate.
// All values are primitive IDs; collecting the report holds no media objects.
function survivalEvidence(samples,afterIdle){
  const stages=[...samples,afterIdle].map(sample=>sample.retained.alive);
  const remaining=stages.at(-1),firstIds=new Set(stages[0].map(entry=>entry.id));
  const persistent=remaining.filter(entry=>firstIds.has(entry.id)&&
    stages.every(stage=>stage.some(item=>item.id===entry.id)));
  return {stages,persistent};
}


async function captureRetainerEvidence(page,session,testInfo,persistent,scope){
  // Document counter growth can occur with no surviving tracked objects.
  // Capture native document candidates in either controlled scenario.
  // WeakRef.deref keeps an object alive through the current JS job. Finish
  // that job and collect before capturing the graph, then resolve heap IDs.
  // Never obtain a debugger handle to the target before taking the snapshot.
  await page.evaluate(scope=>window[scope].settle(),scope);
  await session.send('HeapProfiler.enable');
  await session.send('HeapProfiler.collectGarbage');
  const counters=await session.send('Memory.getDOMCounters');
  const chunks=[];
  const onChunk=({chunk})=>chunks.push(chunk);
  session.on('HeapProfiler.addHeapSnapshotChunk',onChunk);
  try{
    await session.send('HeapProfiler.takeHeapSnapshot',{reportProgress:false});
  }finally{session.off('HeapProfiler.addHeapSnapshotChunk',onChunk)}
  const data=chunks.join('');
  const file=testInfo.outputPath('lifecycle.heapsnapshot');
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,data,'utf8');
  const targets=[];
  try{
    for(const entry of persistent){
      const {result}=await session.send('Runtime.evaluate',{
        expression:'window['+JSON.stringify(scope)+'].findTracked('+JSON.stringify(entry.id)+')',
        objectGroup:'lifecycle-target-id',returnByValue:false
      });
      if(!result.objectId){targets.push({...entry,heapId:null});continue}
      const {heapSnapshotObjectId}=await session.send('HeapProfiler.getHeapObjectId',{objectId:result.objectId});
      targets.push({...entry,heapId:heapSnapshotObjectId==='0'?null:heapSnapshotObjectId});
    }
  }finally{await session.send('Runtime.releaseObjectGroup',{objectGroup:'lifecycle-target-id'})}
  const paths=inspectHeapRetainers(JSON.parse(data),targets.filter(entry=>entry.heapId!==null).map(entry=>entry.heapId),{includeNativeDocuments:true});
  const report={counters,targets,paths};
  await writeFile(testInfo.outputPath('lifecycle-retainers.json'),JSON.stringify(report,null,2),'utf8');
  console.log('lifecycle heap retainer evidence',JSON.stringify(report));
}


test('24 complete native sessions adopt prepared media and release views and installed plugins',async({page},testInfo)=>{
  test.setTimeout(120000);
  await page.goto('/browser/streaming.html');
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {waitForVideoReady}=await import('/src/recovery.js');
    const {mountVideoView}=await import('/src/view.js');
    const {createVideoAnalytics}=await import('/src/plugins/analytics.js');
    const {createVideoQoE}=await import('/src/plugins/qoe.js');
    const {createVideoMediaSession}=await import('/src/media-session.js');
    document.body.replaceChildren();
    const host=document.createElement('div');host.id='full-lifecycle';host.style.width='360px';
    document.body.append(host);
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame()};
    function require(condition,message){if(!condition)throw Error(message)}
    async function advancing(video){
      const deadline=performance.now()+8000;
      while(video.currentTime<=.05){
        require(!video.error&&!video.paused,'Native playback did not start');
        if(performance.now()>=deadline)throw Error('Native playback did not advance');
        await frame();
      }
    }
    const opener=createBrowserSessionOpener(host,{
      configureVideo(video){video.muted=true;video.preload='auto'},
      verifyPrepared:(session,signal)=>waitForVideoReady(session.player,{timeoutMs:8000,signal})
    });
    let completed=0,adoptions=0;
    const tracked=[];
    function track(kind,value){
      // Primitive diagnostic identities distinguish a persistent survivor
      // from a succession of briefly retained, recently destroyed objects.
      tracked.push({kind,cycle:completed,id:tracked.length,ref:new WeakRef(value)});
    }
    function retained(){
      const counts={},connected=[],alive=[];
      for(const {kind,cycle,id,ref} of tracked){
        const value=ref.deref();
        if(!value)continue;
        counts[kind]=(counts[kind]??0)+1;
        alive.push({kind,cycle,id,ageCycles:completed-cycle});
        if(value instanceof Node&&value.isConnected)connected.push(kind);
      }
      return {tracked:tracked.length,counts,connected,alive};
    }
    function trackView(view,root){
      track('view',view);track('layer',root.querySelector('.vp-layer'));
      // This lifecycle never requests a video preview; allocation must be
      // deferred. Assigned preview cleanup is covered in view-lifetime.
      require(!root.querySelector('[data-vp=preview-video]'),'Unused preview media was allocated');
    }
    async function cycle(){
      const id=completed,errors=[];
      const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare,onError:error=>errors.push(error)});
      const player=manager.player;
      track('manager',manager);track('player',player);
      let view;
      const firstSource='/test-media/sintel/trailer.mp4';
      const nextSource='/test-media/bunny/trailer.mp4';
      try{
        await manager.open(firstSource);
        await waitForVideoReady(player,{timeoutMs:8000});
        const first=host.querySelector('.vp-session-surface');
        const firstVideo=first.querySelector('video');
        track('surface',first);track('video',firstVideo);
        const analytics=createVideoAnalytics(player,{onError:error=>errors.push(error)});
        const qoe=createVideoQoE(player,{onError:error=>errors.push(error)});
        const system=createVideoMediaSession(player,{onError:error=>errors.push(error)});
        track('analytics',analytics);track('qoe',qoe);track('mediaSessionBridge',system);
        require(system.supported,'Chromium MediaSession missing');
        player.use(analytics.plugin);player.use(qoe.plugin);player.use(system.plugin);
        system.setMetadata({title:'First '+id});
        // Only the existing warm-up cycle: let Chromium render native
        // controls before replacing them. Their internal SVG documents can
        // otherwise be allocated lazily during a later measured cycle.
        if(id===0)await settle();
        view=mountVideoView(first,player,{video:firstVideo,title:'First '+id,autoChapters:false,hideDelay:0});
        trackView(view,first);
        await settle();
        require(navigator.mediaSession.metadata?.title==='First '+id,'Initial metadata not published');
        require(!first.querySelector('[data-vp=seek]').disabled,'Initial native seek is unavailable');
        qoe.markPlayRequested();
        await player.play();await advancing(firstVideo);
        await manager.prepare(nextSource);
        const hidden=host.querySelector('.vp-session-surface[hidden]');
        const prepared=hidden?.querySelector('video');
        require(prepared&&hidden.inert&&prepared.paused&&prepared.duration>0,'Preparation not ready or not isolated');
        track('surface',hidden);track('video',prepared);
        require(!firstVideo.paused&&host.children.length===2,'Preparation disturbed active media');
        const oldRevision=player.sourceRevision;
        view.destroy();view=null;
        await manager.open(nextSource);
        require(host.children.length===1&&host.firstElementChild===hidden&&!hidden.hidden&&!hidden.inert,
          'Prepared surface was not adopted');
        require(hidden.querySelector('video')===prepared,'Prepared element was replaced');
        require(!first.isConnected&&!firstVideo.hasAttribute('src')&&firstVideo.paused,'Previous surface not released');
        require(player.sourceRevision===oldRevision+1&&!manager.preparationReserved,'Preparation reservation not consumed');
        adoptions++;
        system.setMetadata({title:'Second '+id});
        if(id===0)await settle();
        view=mountVideoView(hidden,player,{video:prepared,title:'Second '+id,autoChapters:false,hideDelay:0});
        trackView(view,hidden);
        await waitForVideoReady(player,{timeoutMs:8000});
        await settle();
        require(navigator.mediaSession.metadata?.title==='Second '+id,'Replacement metadata not published');
        require(!hidden.querySelector('[data-vp=seek]').disabled,'Adopted seek is unavailable');
        qoe.markPlayRequested();
        await player.play();await advancing(prepared);await settle();
        require(analytics.getMetrics().sourceRevision===player.sourceRevision&&analytics.getMetrics().samples>0,
          'Analytics did not follow replacement media');
        require(qoe.getMetrics().sourceRevision===player.sourceRevision&&qoe.getMetrics().samples>0,
          'QoE did not follow replacement media');
        require(errors.length===0,'Unexpected observer error: '+errors.map(String).join('; '));
      }finally{
        try{view?.destroy()}finally{await manager.destroy()}
      }
      require(player.destroyed&&host.children.length===0&&!manager.preparationReserved,'Owned browser session not released');
      require(navigator.mediaSession.metadata===null&&navigator.mediaSession.playbackState==='none','System session state retained');
      require(errors.length===0,'Unexpected teardown error: '+errors.map(String).join('; '));
      completed++;
    }
    window.fullLifecycle={
      host,settle,retained,
      findTracked:id=>tracked.find(entry=>entry.id===id)?.ref.deref(),
      async batch(count){for(let i=0;i<count;i++)await cycle();await settle();return {completed,adoptions}}
    };
  });
  const session=await page.context().newCDPSession(page);
  async function evidence(){
    const listeners={};
    for(const [name,expression] of Object.entries({window:'window',document:'document',host:'window.fullLifecycle.host'})){
      const {result}=await session.send('Runtime.evaluate',{expression,objectGroup:'full-lifecycle',returnByValue:false});
      if(!result.objectId)throw Error('Missing CDP object '+name);
      const response=await session.send('DOMDebugger.getEventListeners',{objectId:result.objectId});
      listeners[name]=response.listeners.map(value=>value.type).sort();
    }
    await session.send('Runtime.releaseObjectGroup',{objectGroup:'full-lifecycle'});
    await session.send('HeapProfiler.collectGarbage');
    const memory=await session.send('Memory.getDOMCounters');
    const heap=await session.send('Runtime.getHeapUsage');
    const retained=await page.evaluate(()=>window.fullLifecycle.retained());
    return {listeners,memory,heap,retained};
  }
  try{
    // One complete warm-up excludes initial platform and SDK allocation.
    await page.evaluate(()=>window.fullLifecycle.batch(1));
    const baseline=await evidence(),samples=[];
    const failures=[];
    console.log('complete native session lifecycle baseline',JSON.stringify(baseline));
    for(let i=0;i<3;i++){
      const progress=await page.evaluate(()=>window.fullLifecycle.batch(8));
      expect(progress).toEqual({completed:1+8*(i+1),adoptions:1+8*(i+1)});
      const sample=await evidence();samples.push(sample);
      console.log('complete native session lifecycle batch',JSON.stringify({batch:i+1,progress,sample}));
      // Preserve every batch's original bounds, but collect the remaining
      // observations before failing so growth can be distinguished from a
      // transient browser allocation. Do not retry or relax a failed bound.
      try{
        expect(sample.listeners).toEqual(baseline.listeners);
        expect(sample.retained.connected).toEqual([]);
        expect(sample.memory.documents).toBeLessThanOrEqual(baseline.memory.documents+1);
        expect(sample.memory.nodes).toBeLessThanOrEqual(baseline.memory.nodes+96);
        expect(sample.memory.jsEventListeners).toBeLessThanOrEqual(baseline.memory.jsEventListeners+12);
      }catch(error){failures.push(error)}
    }
    console.log('complete native session lifecycle evidence',JSON.stringify({cycles:24,warmup:1,baseline,samples}));
    await page.evaluate(()=>window.fullLifecycle.settle());
    const afterIdle=await evidence();
    const survival=survivalEvidence(samples,afterIdle);
    console.log('complete native session survivor identities',JSON.stringify({
      ...survival,afterIdle
    }));
    if(process.env.VIDEO_LIFECYCLE_HEAP==='1'){
      await captureRetainerEvidence(page,session,testInfo,survival.persistent,'fullLifecycle');
    }
    // A controller surviving every sampled batch and idle collection is
    // distinct from a short-lived object awaiting a later collection.
    try{
      expect(survival.persistent.filter(entry=>entry.kind==='player'||entry.kind==='manager')).toEqual([]);
    }catch(error){failures.push(error)}
    expect(samples.at(-1).memory.nodes).toBeLessThanOrEqual(samples[0].memory.nodes+32);
    if(failures.length)throw new AggregateError(failures,'Native lifecycle retention bounds failed');
  }finally{await session.detach()}
});


test('native-only lifecycle baseline repeats equivalent media and system metadata transitions without library',async({page},testInfo)=>{
  test.setTimeout(120000);
  await page.goto('/browser/streaming.html');
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(()=>{
    document.body.replaceChildren();
    const host=document.createElement('div');host.id='native-lifecycle-baseline';host.style.width='360px';
    document.body.append(host);
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame()};
    function require(condition,message){if(!condition)throw Error(message)}
    async function ready(video){
      const deadline=performance.now()+8000;
      while(!Number.isFinite(video.duration)||video.duration<=0){
        require(!video.error,'Native baseline media failed');
        if(performance.now()>=deadline)throw Error('Native baseline metadata not ready');
        await frame();
      }
    }
    async function play(video){
      await video.play();
      const deadline=performance.now()+8000;
      while(video.currentTime<=.05){
        require(!video.error&&!video.paused,'Native baseline playback did not start');
        if(performance.now()>=deadline)throw Error('Native baseline playback did not advance');
        await frame();
      }
    }
    const tracked=[];
    function track(kind,value){
      // Primitive diagnostic identities distinguish a persistent survivor
      // from a succession of briefly retained, recently destroyed objects.
      tracked.push({kind,cycle:completed,id:tracked.length,ref:new WeakRef(value)});
    }
    function retained(){
      const counts={},connected=[],alive=[];
      for(const {kind,cycle,id,ref} of tracked){
        const value=ref.deref();
        if(!value)continue;
        counts[kind]=(counts[kind]??0)+1;
        alive.push({kind,cycle,id,ageCycles:completed-cycle});
        if(value.isConnected)connected.push(kind);
      }
      return {tracked:tracked.length,counts,connected,alive};
    }
    function surface(source,prepared){
      const root=document.createElement('div'),video=document.createElement('video');
      track('surface',root);track('video',video);
      root.className='vp-session-surface';
      root.hidden=prepared;root.inert=prepared;
      video.muted=true;video.controls=true;video.playsInline=true;video.preload='auto';
      root.append(video);host.append(root);video.src=source;
      return {root,video};
    }
    function mount(entry){
      const layer=document.createElement('div');
      layer.className='vp-layer';
      // Match the native view's additional preview media lifetime without
      // importing any player or plugin implementation.
      const preview=document.createElement('video');
      preview.muted=true;preview.playsInline=true;preview.preload='none';preview.hidden=true;
      track('layer',layer);track('preview',preview);
      layer.append(preview);entry.root.append(layer);entry.root.classList.add('vp-player');
      entry.video.controls=false;entry.preview=preview;entry.layer=layer;
    }
    function release(entry){
      if(!entry)return;
      if(entry.preview){entry.preview.removeAttribute('src');entry.preview.load();entry.layer.remove()}
      entry.video.pause();entry.video.srcObject=null;entry.video.removeAttribute('src');entry.video.load();
      entry.root.remove();
    }
    let completed=0;
    async function cycle(){
      let first,second;
      const session=navigator.mediaSession;
      try{
        first=surface('/test-media/sintel/trailer.mp4',false);
        await ready(first.video);
        // Match the native-control rendering opportunity in the managed
        // warm-up without changing any measured playback cycle.
        if(completed===0)await settle();
        mount(first);await settle();
        session.setActionHandler('play',()=>{void first.video.play()});
        session.setActionHandler('pause',()=>first.video.pause());
        session.metadata=new MediaMetadata({title:'First '+completed});
        session.playbackState='playing';await play(first.video);
        session.setPositionState({duration:first.video.duration,position:first.video.currentTime,playbackRate:1});
        second=surface('/test-media/bunny/trailer.mp4',true);
        await ready(second.video);
        require(second.video.paused&&!first.video.paused,'Native baseline preparation disturbed playback');
        release(first);first=null;
        session.playbackState='none';session.setPositionState();
        second.root.hidden=false;second.root.inert=false;
        if(completed===0)await settle();
        mount(second);await settle();
        session.setActionHandler('play',()=>{void second.video.play()});
        session.setActionHandler('pause',()=>second.video.pause());
        session.metadata=new MediaMetadata({title:'Second '+completed});
        session.playbackState='playing';await play(second.video);
        session.setPositionState({duration:second.video.duration,position:second.video.currentTime,playbackRate:1});
        await settle();
      }finally{
        session.setActionHandler('play',null);session.setActionHandler('pause',null);
        session.metadata=null;session.playbackState='none';session.setPositionState();
        release(first);release(second);
      }
      require(host.children.length===0,'Native baseline left a surface');
      completed++;
    }
    window.nativeLifecycleBaseline={host,retained,settle,
      findTracked:id=>tracked.find(entry=>entry.id===id)?.ref.deref(),
      async batch(count){for(let i=0;i<count;i++)await cycle();await settle();return completed}
    };
  });
  const session=await page.context().newCDPSession(page);
  async function evidence(){
    await session.send('HeapProfiler.collectGarbage');
    const memory=await session.send('Memory.getDOMCounters');
    const heap=await session.send('Runtime.getHeapUsage');
    const retained=await page.evaluate(()=>window.nativeLifecycleBaseline.retained());
    return {...memory,heap,retained};
  }
  try{
    await page.evaluate(()=>window.nativeLifecycleBaseline.batch(1));
    const baseline=await evidence(),samples=[];
    console.log('native-only lifecycle baseline',JSON.stringify(baseline));
    for(let i=0;i<3;i++){
      const completed=await page.evaluate(()=>window.nativeLifecycleBaseline.batch(8));
      expect(completed).toBe(1+8*(i+1));
      const sample=await evidence();samples.push(sample);
      console.log('native-only lifecycle batch',JSON.stringify({batch:i+1,completed,sample}));
    }
    console.log('native-only lifecycle evidence',JSON.stringify({cycles:24,warmup:1,baseline,samples}));
    await page.evaluate(()=>window.nativeLifecycleBaseline.settle());
    const afterIdle=await evidence();
    const survival=survivalEvidence(samples,afterIdle);
    console.log('native-only survivor identities',JSON.stringify({...survival,afterIdle}));
    if(process.env.VIDEO_LIFECYCLE_HEAP==='1'){
      await captureRetainerEvidence(page,session,testInfo,survival.persistent,'nativeLifecycleBaseline');
    }
    for(const sample of samples){
      expect(sample.retained.connected).toEqual([]);
      expect(sample.documents).toBeLessThanOrEqual(baseline.documents+1);
      expect(sample.nodes).toBeLessThanOrEqual(baseline.nodes+96);
      expect(sample.jsEventListeners).toBeLessThanOrEqual(baseline.jsEventListeners+12);
    }
    expect(samples.at(-1).nodes).toBeLessThanOrEqual(samples[0].nodes+32);
  }finally{await session.detach()}
});
