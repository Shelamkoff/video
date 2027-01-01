import {test,expect} from './view-coverage-fixture.mjs';

test.beforeEach(async({page})=>{
  await page.goto('/browser/streaming.html');
});

test('AirPlay button follows changes to both media attributes and releases its slot',async({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {createRemotePlaybackPlugin}=await import('/src/remote-playback.js');
    const video=document.querySelector('#media'),slot=document.createElement('div');
    slot.id='route-slot';document.body.append(slot);
    // Use real media attributes and MutationObserver. Only the receiver picker is simulated.
    const route=window.routeTest={prompts:0};
    Object.defineProperties(video,{
      remote:{value:undefined},
      webkitShowPlaybackTargetPicker:{value(){route.prompts++}}
    });
    video.setAttribute('x-webkit-airplay','deny');
    route.player=createVideoPlayer(createNativeProvider(video));
    route.remove=route.player.use(createRemotePlaybackPlugin(video,slot));
  });
  const button=page.locator('#route-slot button'),video=page.locator('#media');
  try{
    await expect(button).toHaveCount(1);
    await expect(button).toBeHidden();
    await video.evaluate(el=>el.removeAttribute('x-webkit-airplay'));
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName('AirPlay');
    await button.click();
    await video.evaluate(el=>el.setAttribute('disableremoteplayback',''));
    await expect(button).toBeHidden();
    await video.evaluate(el=>el.removeAttribute('disableremoteplayback'));
    await expect(button).toBeVisible();
    await button.click();
    expect(await page.evaluate(()=>window.routeTest.prompts)).toBe(2);
    await page.evaluate(()=>window.routeTest.remove());
    await expect(button).toHaveCount(0);
  }finally{await page.evaluate(()=>window.routeTest.player.destroy())}
});

test('view restores native controls, DOM and subscriptions even when preview cleanup fails',async({page})=>{
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.id='preview-cleanup-failure';root.className='host-class';root.style.width='640px';
    root.append(video);document.body.append(root);
    video.controls=true;
    const listeners=new Set(),errors=new Set();
    let plays=0;
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:20,playbackRate:1}),
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
      play(){plays++},pause(){},seek(){},setPlaybackRate(){}
    });
    const view=mountVideoView(root,player,{video,autoChapters:false,previewSource:'/test-media/sintel/trailer.mp4'});
    window.previewCleanupFailure={root,video,player,view,mountVideoView,listeners,errors,get plays(){return plays}};
  });
  const root=page.locator('#preview-cleanup-failure'),seek=root.getByRole('slider',{name:'Seek'});
  try{
    await expect(seek).toBeEnabled();
    await seek.hover();
    await expect(root.locator('[data-vp=preview-video]')).toHaveAttribute('src','/test-media/sintel/trailer.mp4');
    const result=await page.evaluate(()=>{
      const fixture=window.previewCleanupFailure;
      const {root,video,player,view,mountVideoView,listeners,errors}=fixture;
      const oldPlay=root.querySelector('[data-vp=play]'),preview=root.querySelector('[data-vp=preview-video]');
      const failure=Error('preview cleanup failed');
      preview.load=()=>{throw failure};
      let caught=false;
      try{view.destroy()}catch(error){caught=error instanceof AggregateError&&error.errors.includes(failure)}
      view.destroy();oldPlay.click();video.click();
      const restored=video.controls&&root.className==='host-class'&&root.children.length===1&&
        !root.hasAttribute('tabindex')&&!root.hasAttribute('role')&&!root.hasAttribute('aria-label')&&!root.hasAttribute('aria-keyshortcuts');
      const released=listeners.size===0&&errors.size===0;
      const next=mountVideoView(root,player,{video,autoChapters:false});
      const remounted=root.querySelectorAll('.vp-layer').length===1&&!video.controls;
      next.destroy();
      return {caught,restored,released,remounted,plays:fixture.plays,previewSource:preview.getAttribute('src')};
    });
    expect(result).toEqual({caught:true,restored:true,released:true,remounted:true,plays:0,previewSource:null});
  }finally{
    await page.evaluate(()=>{
      const {view,player,root}=window.previewCleanupFailure;
      try{view.destroy()}finally{try{player.destroy()}finally{root.remove()}}
    });
  }
});

test('view rollback removes partially installed DOM event listeners after registration fails',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    video.controls=true;root.append(video);document.body.append(root);
    const listeners=new Set(),signals=[];
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:20}),
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){}
    });
    const add=video.addEventListener,failure=Error('partial event registration failed');
    video.addEventListener=function(name,handler,options){
      signals.push({name,signal:options.signal});
      add.call(this,name,handler,options);
      if(name==='pointerup')throw failure;
    };
    let caught=false;
    try{mountVideoView(root,player,{video,autoChapters:false})}catch(error){caught=error===failure}
    finally{video.addEventListener=add}
    const aborted=signals.map(entry=>entry.name).join(',')==='pointerdown,pointermove,pointerup'&&signals.every(entry=>entry.signal.aborted);
    const restored=video.controls&&root.children.length===1&&!root.hasAttribute('tabindex')&&!root.classList.contains('vp-player');
    const next=mountVideoView(root,player,{video,autoChapters:false});
    const remounted=root.querySelectorAll('.vp-layer').length===1;
    next.destroy();player.destroy();root.remove();
    return {caught,aborted,restored,remounted,subscriptions:listeners.size};
  });
  expect(result).toEqual({caught:true,aborted:true,restored:true,remounted:true,subscriptions:0});
});

test('view retains root ownership throughout synchronous unsubscription and restoration',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    video.controls=true;root.append(video);document.body.append(root);
    let tried=false,refused=false,unexpected;
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:20}),
      subscribe(){return()=>{
        if(tried)return;
        tried=true;
        try{unexpected=mountVideoView(root,player,{video,autoChapters:false})}
        catch(error){refused=/already mounted/.test(error.message)}
      }},play(){},pause(){}
    });
    const first=mountVideoView(root,player,{video,autoChapters:false});
    first.destroy();
    const restored=video.controls&&root.children.length===1&&!root.hasAttribute('role');
    unexpected?.destroy();
    const next=mountVideoView(root,player,{video,autoChapters:false});
    const remounted=root.querySelectorAll('.vp-layer').length===1&&!video.controls;
    next.destroy();player.destroy();root.remove();
    return {tried,refused,restored,remounted};
  });
  expect(result).toEqual({tried:true,refused:true,restored:true,remounted:true});
});


test('view discovers newly available timeline and display readers and drops stale capability results',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.append(video);document.body.append(root);
    const listeners=new Set();
    const emit=()=>{for(const listener of [...listeners])listener()};
    let stateReads=0,timelineReads=0,displayReads=0;
    let stateReader=null,oldTimeline=null,oldDisplay=null,exit=0,enter=0;
    const sample={paused:true,ended:false,currentTime:60,duration:Infinity,live:true,playbackRate:1};
    const provider={
      getState(){stateReads++;return stateReader?stateReader():sample},
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      play(){},pause(){},seek(){},
      requestFullscreen(){enter++},exitFullscreen(){exit++}
    };
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const view=mountVideoView(root,player,{video,autoChapters:false});
    const seek=root.querySelector('[data-vp=seek]'),fullscreen=root.querySelector('[data-vp=fullscreen]');
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    const observe=()=>({disabled:seek.disabled,min:Number(seek.min),max:Number(seek.max),label:fullscreen.getAttribute('aria-label')});
    await settle();
    const initial=observe();
    provider.getTimeline=()=>{timelineReads++;return oldTimeline??{buffered:[[50,75]],seekable:[[40,90]]}};
    provider.getDisplayState=()=>{displayReads++;return oldDisplay??{fullscreen:true,pictureInPicture:false}};
    const before=[stateReads,timelineReads,displayReads];
    for(let i=0;i<1000;i++)emit();
    await settle();
    const discovered=observe(),burst=[stateReads,timelineReads,displayReads].map((value,index)=>value-before[index]);
    fullscreen.click();await settle();
    let resolveTimeline,resolveDisplay,resolveState;
    oldTimeline=new Promise(resolve=>{resolveTimeline=resolve});
    oldDisplay=new Promise(resolve=>{resolveDisplay=resolve});
    const hold=new Promise(resolve=>{resolveState=resolve});
    stateReader=()=>hold;
    emit();await settle();
    const pendingCounts=[stateReads,timelineReads,displayReads];
    delete provider.getTimeline;delete provider.getDisplayState;
    emit();await settle();
    const dropped=observe();
    // Even though all three earlier observations were still pending, a
    // capability change has its own frame and the auxiliary results detach.
    provider.getTimeline=()=>{timelineReads++;return {buffered:[],seekable:[[20,80]]}};
    provider.getDisplayState=()=>{displayReads++;return {fullscreen:false,pictureInPicture:false}};
    emit();await settle();
    const restored=observe(),newReads=[stateReads,timelineReads,displayReads].map((value,index)=>value-pendingCounts[index]);
    resolveTimeline({buffered:[],seekable:[[1,999]]});
    resolveDisplay({fullscreen:true,pictureInPicture:true});
    stateReader=null;resolveState(sample);await settle();
    const afterLate=observe();
    view.destroy();player.destroy();root.remove();
    return {initial,discovered,burst,dropped,restored,newReads,afterLate,enter,exit,subscriptions:listeners.size};
  });
  expect(result).toEqual({
    initial:{disabled:true,min:0,max:1,label:'Fullscreen'},
    discovered:{disabled:false,min:40,max:90,label:'Exit fullscreen'},
    burst:[1,1,1],
    dropped:{disabled:true,min:40,max:90,label:'Fullscreen'},
    restored:{disabled:false,min:20,max:80,label:'Fullscreen'},
    newReads:[0,1,1],
    afterLate:{disabled:false,min:20,max:80,label:'Fullscreen'},
    enter:0,exit:1,subscriptions:0
  });
});


test('view updates dynamic controls and shortcuts and isolates obsolete settings choices',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.append(video);document.body.append(root);
    const listeners=new Set(),calls=[];
    const emit=()=>{for(const listener of [...listeners])listener()};
    const provider={
      getState:()=>({paused:true,ended:false,currentTime:8,duration:20,playbackRate:1,muted:false,volume:.7}),
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      play(){},pause(){}
    };
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const view=mountVideoView(root,player,{video,autoChapters:false,chapters:[{start:0,title:'Start'},{start:10,title:'Next'}]});
    const el=name=>root.querySelector('[data-vp="'+name+'"]');
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    function keys(){return root.getAttribute('aria-keyshortcuts')}
    function visibility(){return ['mute','volume','fullscreen','settings','pip'].map(name=>!el(name).hidden)}
    function command(key){
      const event=new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true});
      root.dispatchEvent(event);return event.defaultPrevented;
    }
    await settle();
    const initial={visible:visibility(),seek:!el('seek').disabled,markers:el('markers').children.length,keys:keys()};
    let resolveOld;
    const oldChoices=new Promise(resolve=>{resolveOld=resolve});
    Object.assign(provider,{
      setMuted:value=>calls.push(['mute',value]),setVolume:value=>calls.push(['volume',value]),
      seek:value=>calls.push(['seek',value]),requestFullscreen:()=>calls.push(['fullscreen']),
      exitFullscreen(){},requestPictureInPicture:()=>calls.push(['pip']),exitPictureInPicture(){},
      getDisplayState:()=>({fullscreen:false,pictureInPicture:false}),
      setPlaybackRate:value=>calls.push(['rate',value]),
      getQualities:()=>oldChoices,setQuality:id=>calls.push(['quality',id])
    });
    emit();await settle();
    const gained={visible:visibility(),seek:!el('seek').disabled,markers:el('markers').children.length,keys:keys()};
    const accepted=['m','f','ArrowRight'].map(command);
    el('settings').click();await settle();
    const initiallyPending=el('quality').disabled;
    delete provider.getQualities;delete provider.setQuality;
    delete provider.seek;delete provider.setMuted;delete provider.setVolume;
    delete provider.requestFullscreen;delete provider.exitFullscreen;
    delete provider.requestPictureInPicture;delete provider.exitPictureInPicture;
    emit();await settle();
    const dropped={visible:visibility(),seek:!el('seek').disabled,markers:el('markers').children.length,keys:keys(),
      qualityHidden:el('quality-row').hidden,menuOpen:!el('menu').hidden};
    const rejected=['m','f','ArrowRight'].map(command);
    // Rejected or removed choices must not return after their old promise settles.
    resolveOld([{id:'obsolete',label:'Obsolete quality',active:true}]);await settle();
    const oldChoicesCleared=el('quality').options.length===0&&el('quality').disabled;
    provider.getQualities=()=>[{id:'new',label:'New quality',active:true}];
    provider.setQuality=id=>calls.push(['quality',id]);
    emit();await settle();
    const restored={visible:!el('quality-row').hidden,disabled:el('quality').disabled,options:Array.from(el('quality').options,o=>o.value)};
    // Host attributes remain host-owned across future capability changes.
    root.setAttribute('aria-keyshortcuts','X');
    provider.seek=value=>calls.push(['seek',value]);
    emit();await settle();
    const hostKeys=keys();
    view.destroy();player.destroy();
    const finalKeys=keys();root.remove();
    return {initial,gained,accepted,initiallyPending,dropped,rejected,oldChoicesCleared,restored,hostKeys,finalKeys,calls,subscriptions:listeners.size};
  });
  expect(result).toEqual({
    initial:{visible:[false,false,false,false,false],seek:false,markers:0,keys:'Space K'},
    gained:{visible:[true,true,true,true,true],seek:true,markers:1,keys:'Space K M F ArrowLeft ArrowRight'},
    accepted:[true,true,true],initiallyPending:true,
    dropped:{visible:[false,false,false,true,false],seek:false,markers:0,keys:'Space K',qualityHidden:true,menuOpen:true},
    rejected:[false,false,false],oldChoicesCleared:true,
    restored:{visible:true,disabled:false,options:['new']},
    hostKeys:'X',finalKeys:'X',calls:[['mute',true],['fullscreen'],['seek',13]],subscriptions:0
  });
});


test('view switches dynamic error channels without duplicate or obsolete delivery',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.append(video);document.body.append(root);
    const states=new Set(),handlers=new Set(),saved=[];
    let registrations=0,removals=0;
    const provider={
      getState:()=>({paused:true,ended:false,currentTime:0,duration:20,playbackRate:1}),
      subscribe(fn){states.add(fn);return()=>states.delete(fn)},play(){},pause(){}
    };
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const view=mountVideoView(root,player,{video,autoChapters:false});
    const status=root.querySelector('[data-vp=status]');
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    const emit=()=>{for(const fn of [...states])fn()};
    const nativeError=()=>video.dispatchEvent(new Event('error'));
    const clear=()=>video.dispatchEvent(new Event('playing'));
    const sdkError=(fn,message,fatal=true)=>fn({provider:'custom',code:'failure',message,fatal});
    const message=()=>status.hidden?null:status.textContent;
    const register=fn=>{
      registrations++;handlers.add(fn);saved.push(fn);
      return()=>{removals++;handlers.delete(fn)};
    };
    await settle();nativeError();const initial=message();clear();
    provider.subscribeErrors=register;
    for(let i=0;i<1000;i++)emit();
    await settle();
    const firstCounts=[registrations,removals,handlers.size];
    nativeError();const duplicate=message();
    sdkError(saved[0],'Recoverable',false);const recoverable=message();
    sdkError(saved[0],'Current SDK error');const current=message();clear();
    delete provider.subscribeErrors;emit();await settle();
    const droppedCounts=[registrations,removals,handlers.size];
    sdkError(saved[0],'Obsolete SDK error');const obsolete=message();
    nativeError();const fallback=message();clear();
    provider.subscribeErrors=register;emit();await settle();
    sdkError(saved[0],'Obsolete SDK error');const stale=message();
    sdkError(saved[1],'Replacement SDK error');const replacement=message();
    view.destroy();player.destroy();root.remove();
    sdkError(saved[1],'Late SDK error');
    return {initial,firstCounts,duplicate,recoverable,current,droppedCounts,obsolete,fallback,stale,replacement,
      final:[registrations,removals,handlers.size,states.size],afterDestroy:message()};
  });
  expect(result).toEqual({
    initial:'Video could not be loaded',firstCounts:[1,0,1],duplicate:null,recoverable:null,
    current:'Current SDK error',droppedCounts:[1,1,0],obsolete:null,fallback:'Video could not be loaded',
    stale:null,replacement:'Replacement SDK error',final:[2,2,0,0],afterDestroy:'Replacement SDK error'
  });
});

test('a failed dynamic error subscription leaves native fallback and is not retried on each notification',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.append(video);document.body.append(root);
    let listener,oldError,attempts=0,removals=0;
    const provider={getState:()=>({paused:true,ended:false,currentTime:0,duration:20}),
      subscribe(fn){listener=fn;return()=>{listener=null}},play(){},pause(){}};
    const player=createVideoPlayer(provider,{dynamicCapabilities:true});
    const view=mountVideoView(root,player,{video,autoChapters:false});
    const status=root.querySelector('[data-vp=status]');
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    const clear=()=>video.dispatchEvent(new Event('playing'));
    await settle();
    provider.subscribeErrors=fn=>{attempts++;oldError=fn;throw Error('Error channel registration failed')};
    listener();await settle();
    const failed=status.hidden?null:status.textContent;
    // The registration failure is a nonfatal status, not a fatal media
    // error. A playing event does not clear it. Assert that the rejected
    // subscription cannot replace the original diagnostic.
    clear();
    const beforeLate={hidden:status.hidden,message:status.textContent};
    oldError({provider:'custom',code:'old',message:'Obsolete error',fatal:true});
    const inactive=status.hidden===beforeLate.hidden&&status.textContent===beforeLate.message;
    for(let i=0;i<5;i++){listener();await settle()}
    const failedAttempts=attempts;
    video.dispatchEvent(new Event('error'));
    const fallback=status.textContent;
    clear();delete provider.subscribeErrors;listener();await settle();
    let fresh;
    provider.subscribeErrors=fn=>{attempts++;fresh=fn;return()=>{removals++}};
    listener();await settle();
    fresh({provider:'custom',code:'new',message:'New SDK error',fatal:true});
    const replacement=status.textContent;
    view.destroy();player.destroy();root.remove();
    return {failed,inactive,failedAttempts,fallback,replacement,attempts,removals,released:listener===null};
  });
  expect(result).toEqual({
    failed:'Error channel registration failed',inactive:true,failedAttempts:1,
    fallback:'Video could not be loaded',replacement:'New SDK error',attempts:2,removals:1,released:true
  });
});


test('unused preview metadata changes do not start native media load cycles',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.append(video);document.body.append(root);
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:12}),
      subscribe:()=>()=>{},play(){},pause(){},seek(){}
    });
    const nativeLoad=HTMLMediaElement.prototype.load,calls=[];
    let view;
    HTMLMediaElement.prototype.load=function(){
      if(this.matches('[data-vp=preview-video]'))calls.push(this.getAttribute('src'));
      return nativeLoad.call(this);
    };
    try{
      view=mountVideoView(root,player,{video,autoChapters:false,previewSource:'/test-media/sintel/trailer.mp4'});
      const count=()=>root.querySelectorAll('[data-vp=preview-video]').length;
      const allocations=[count()];
      view.setMetadata({previewSource:'/test-media/bunny/trailer.mp4'});
      allocations.push(count());
      view.setMetadata({previewSource:'/test-media/bunny/trailer.mp4',thumbnails:{at:()=>null}});
      allocations.push(count());
      view.setMetadata({previewSource:'/test-media/sintel/trailer.mp4'});
      allocations.push(count());
      view.destroy();
      view.destroy();
      return {loads:[...calls],allocations,remaining:root.querySelectorAll('video').length};
    }finally{
      try{view?.destroy()}finally{
        HTMLMediaElement.prototype.load=nativeLoad;player.destroy();root.remove();
      }
    }
  });
  expect(result).toEqual({loads:[],allocations:[0,0,0,0],remaining:1});
});

test('changing preview metadata releases assigned media once and preserves lazy replacement',async({page})=>{
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.id='preview-ownership';root.style.width='640px';
    video.style.width='640px';video.style.height='360px';
    root.append(video);document.body.append(root);
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:12}),
      subscribe:()=>()=>{},play(){},pause(){},seek(){}
    });
    const view=mountVideoView(root,player,{video,autoChapters:false,previewSource:'/test-media/sintel/trailer.mp4'});
    window.previewOwnership={root,view,player,preview:null,calls:[],destroy(){try{view.destroy()}finally{player.destroy();root.remove()}}};
  });
  const root=page.locator('#preview-ownership'),seek=root.getByRole('slider',{name:'Seek'});
  try{
    await expect(seek).toBeEnabled();
    await expect(root.locator('[data-vp=preview-video]')).toHaveCount(0);
    await seek.hover();
    await expect(root.locator('[data-vp=preview-video]')).toHaveAttribute('src','/test-media/sintel/trailer.mp4');
    const result=await page.evaluate(()=>{
      const fixture=window.previewOwnership;
      const {view,calls,root}=fixture;
      const preview=root.querySelector('[data-vp=preview-video]');
      fixture.preview=preview;
      const nativeLoad=preview.load;
      preview.load=function(){calls.push(this.getAttribute('src'));return nativeLoad.call(this)};
      view.setMetadata({title:'Same source',previewSource:'/test-media/sintel/trailer.mp4'});
      const unchanged={src:preview.getAttribute('src'),loads:calls.length};
      view.setMetadata({previewSource:'/test-media/bunny/trailer.mp4'});
      const released={src:preview.getAttribute('src'),loads:calls.length};
      view.setMetadata({previewSource:'/test-media/sintel/trailer.mp4',thumbnails:{at:()=>null}});
      view.setMetadata({previewSource:'/test-media/bunny/trailer.mp4'});
      return {unchanged,released,replacement:{src:preview.getAttribute('src'),loads:calls.length}};
    });
    expect(result).toEqual({
      unchanged:{src:'/test-media/sintel/trailer.mp4',loads:0},
      released:{src:null,loads:1},
      replacement:{src:null,loads:1}
    });
    // Move away before a fresh hover to prove the new resource is still lazy.
    // Metadata replacement may leave the title empty; do not depend on it
    // having a pointer-interactable bounding box.
    await page.mouse.move(1,1);
    await seek.hover();
    await expect(root.locator('[data-vp=preview-video]')).toHaveAttribute('src','/test-media/bunny/trailer.mp4');
    const destroyed=await page.evaluate(()=>{
      const {root,view,preview,calls}=window.previewOwnership;
      const reused=root.querySelector('[data-vp=preview-video]')===preview;
      view.destroy();view.destroy();
      return {reused,src:preview.getAttribute('src'),loads:calls.length,connected:preview.isConnected};
    });
    expect(destroyed).toEqual({reused:true,src:null,loads:2,connected:false});
  }finally{await page.evaluate(()=>window.previewOwnership.destroy())}
});


for(const action of ['released','failed-reset']){
  test('preview cleanup retains resource ownership through '+action,async({page})=>{
    await page.addStyleTag({url:'/src/styles.css'});
    await page.evaluate(async()=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {mountVideoView}=await import('/src/view.js');
      const root=document.createElement('div'),video=document.createElement('video');
      root.id='preview-reset-ownership';root.style.width='640px';root.append(video);document.body.append(root);
      const player=createVideoPlayer({
        getState:()=>({paused:true,ended:false,currentTime:0,duration:12}),
        subscribe:()=>()=>{},play(){},pause(){},seek(){}
      });
      const view=mountVideoView(root,player,{video,autoChapters:false,previewSource:'/test-media/sintel/trailer.mp4'});
      window.previewResetOwnership={root,player,view};
    });
    const root=page.locator('#preview-reset-ownership'),seek=root.getByRole('slider',{name:'Seek'});
    try{
      await expect(seek).toBeEnabled();
      await seek.hover();
      await expect(root.locator('[data-vp=preview-video]')).toHaveAttribute('src','/test-media/sintel/trailer.mp4');
      const result=await page.evaluate(action=>{
        const {root,view}=window.previewResetOwnership;
        const preview=root.querySelector('[data-vp=preview-video]');
        const nativeLoad=preview.load,failure=Error('preview reset failed'),calls=[];
        preview.load=function(){
          calls.push(this.getAttribute('src'));
          if(action==='failed-reset'&&calls.length===1)throw failure;
          return nativeLoad.call(this);
        };
        let caught=false;
        try{view.setMetadata({previewSource:'/test-media/bunny/trailer.mp4'})}
        catch(error){if(error!==failure)throw error;caught=true}
        const before={src:preview.getAttribute('src'),loads:calls.length};
        view.destroy();view.destroy();
        return {caught,before,after:{src:preview.getAttribute('src'),loads:calls.length,connected:preview.isConnected}};
      },action);
      expect(result).toEqual({
        caught:action==='failed-reset',
        before:{src:null,loads:1},
        after:{src:null,loads:action==='failed-reset'?2:1,connected:false}
      });
    }finally{
      await page.evaluate(()=>{
        const {view,player,root}=window.previewResetOwnership;
        try{view.destroy()}finally{try{player.destroy()}finally{root.remove()}}
      });
    }
  });
}

async function mountChapterSelection(page,normalized=false){
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async normalized=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const {createVideoChapters}=await import('/src/chapters.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.id='chapter-selection';root.style.width='640px';root.append(video);document.body.append(root);
    let state={currentTime:10,duration:100,paused:true,ended:false,volume:1,muted:false,playbackRate:1};
    const listeners=new Set(),seeks=[];
    function update(patch){state={...state,...patch};for(const listener of listeners)listener()}
    const player=createVideoPlayer({getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      play(){},pause(){},seek(time){seeks.push(time);update({currentTime:time})},setPlaybackRate(rate){update({playbackRate:rate})}});
    const chapters=[{start:0,title:'Opening'},{start:40,title:'Middle'}];
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,
      chapters:normalized?createVideoChapters(chapters).items:chapters});
    window.chapterSelection={view,player,seeks,update};
  },normalized);
  const root=page.locator('#chapter-selection');
  const select=root.locator('[data-vp=chapter]');
  await expect(root.getByRole('slider',{name:'Seek'})).toBeEnabled();
  await root.getByRole('button',{name:'Settings'}).click();
  await expect(select).toBeVisible();
  await expect(select.locator('option')).toHaveText(['Choose chapter','0:00 · Opening','0:40 · Middle']);
  await select.focus();
  await expect(select).toBeFocused();
  return {root,select};
}

test('normalized chapter intervals can be mounted, replaced and selected',async({page})=>{
  const {root,select}=await mountChapterSelection(page,true);
  try{
    await page.evaluate(async()=>{
      const {createVideoChapters}=await import('/src/chapters.js');
      const index=createVideoChapters([{start:0,end:5,title:'Intro'},{start:20,title:'Finale'}]);
      window.chapterSelection.view.setMetadata({chapters:index.items});
    });
    await expect(select.locator('option')).toHaveText(['Choose chapter','0:00 · Intro','0:20 · Finale']);
    await expect(select).toHaveValue('');
    await select.selectOption('20');
    await expect(root.locator('[data-vp=current]')).toHaveText('0:20');
    await expect(select).toHaveValue('20');
    expect(await page.evaluate(()=>window.chapterSelection.seeks)).toEqual([20]);
  }finally{
    await page.evaluate(()=>{const t=window.chapterSelection;t.view.destroy();t.player.destroy()});
  }
});

for(const scenario of ['replace','unchanged','remove','stale']){
  test('chapter selection preserves current choices and ownership: '+scenario,async({page})=>{
    const {root,select}=await mountChapterSelection(page);
    try{
      if(scenario==='replace'){
        await page.evaluate(()=>window.chapterSelection.view.setMetadata({chapters:[{start:0,title:'New opening'},{start:60,title:'New scene'}]}));
        await expect(select.locator('option')).toHaveText(['Choose chapter','0:00 · New opening','1:00 · New scene']);
        await expect(select).toBeFocused();
        await select.selectOption('60');
        await expect.poll(()=>page.evaluate(()=>window.chapterSelection.seeks)).toEqual([60]);
      }else if(scenario==='unchanged'){
        // A tentative focused choice is not yet a seek command. Ordinary
        // playback observations and a larger unchanged window retain it.
        await select.evaluate(el=>{el.value='40'});
        await page.evaluate(()=>window.chapterSelection.update({currentTime:15,duration:120}));
        await expect(root.locator('[data-vp=current]')).toHaveText('0:15');
        await expect(root.locator('[data-vp=duration]')).toHaveText('2:00');
        await expect(select).toHaveValue('40');
        await expect(select).toBeFocused();
      }else if(scenario==='remove'){
        await page.evaluate(()=>window.chapterSelection.view.setMetadata({chapters:[]}));
        await expect(select).toBeHidden();
        await expect(select).toBeDisabled();
        await expect(select.locator('option')).toHaveCount(0);
        await select.evaluate(el=>{el.value='40';el.dispatchEvent(new Event('change',{bubbles:true}))});
      }else{
        // Simulate a delayed selection carrying an option from the old list.
        await select.evaluate(el=>{
          const obsolete=el.querySelector('option[value="40"]');
          window.chapterSelection.view.setMetadata({chapters:[{start:0,title:'Opening'},{start:60,title:'New scene'}]});
          el.append(obsolete);el.value='40';el.dispatchEvent(new Event('change',{bubbles:true}));
        });
      }
      if(scenario!=='replace')expect(await page.evaluate(()=>window.chapterSelection.seeks)).toEqual([]);
    }finally{
      await page.evaluate(()=>{const t=window.chapterSelection;t.view.destroy();t.player.destroy()});
    }
  });
}

for(const scenario of ['sync','async','gap']){
  test('a rejected native chapter selection can retry the same destination: '+scenario,async({page})=>{
    await page.addStyleTag({url:'/src/styles.css'});
    await page.evaluate(async scenario=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {createNativeProvider}=await import('/src/native.js');
      const {mountVideoView}=await import('/src/view.js');
      const root=document.createElement('div'),video=document.createElement('video');
      root.id='chapter-retry';root.style.width='640px';root.append(video);document.body.append(root);
      video.preload='auto';
      const metadata=new Promise((resolve,reject)=>{
        video.addEventListener('loadedmetadata',resolve,{once:true});
        video.addEventListener('error',()=>reject(Error('Silent fixture metadata failed')),{once:true});
      });
      // Existing four-second, silent, local synthetic fixture.
      video.src='/.test-media/preview-fit.mp4';await metadata;
      if(scenario==='gap'){
        const seeked=new Promise(resolve=>video.addEventListener('seeked',resolve,{once:true}));
        video.currentTime=1;await seeked;
      }
      const native=createNativeProvider(video),attempts=[],changes=[];
      const player=createVideoPlayer({...native,seek(time){
        attempts.push(time);
        if(attempts.length===1){
          const failure=Error('Chapter seek refused');
          if(scenario==='sync')throw failure;
          return Promise.reject(failure);
        }
        return native.seek(time);
      }});
      const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,settingsRefreshInterval:250,
        chapters:[{start:0,end:scenario==='gap'?.5:2,title:'Opening'},{start:2,title:'Finale'}]});
      // Capture the user's selection before the view handles an immediately rejected command.
      root.querySelector('[data-vp=chapter]').addEventListener('change',event=>changes.push({trusted:event.isTrusted,value:event.target.value}),true);
      window.chapterRetry={root,video,player,view,attempts,changes};
    },scenario);
    const root=page.locator('#chapter-retry'),select=root.getByRole('combobox',{name:'Chapter'}),settings=root.getByRole('button',{name:'Settings'});
    try{
      await expect(root.getByRole('slider',{name:'Seek'})).toBeEnabled();
      await settings.click();
      await expect(select).toHaveValue(scenario==='gap'?'':'0');
      await select.focus();await page.keyboard.press('End');
      await expect(root.locator('[data-vp=status]')).toHaveText('Chapter seek refused');
      await expect(select).toHaveValue(scenario==='gap'?'':'0');
      await expect(select).toBeFocused();
      await expect(settings).toHaveAttribute('aria-expanded','true');
      expect(await page.evaluate(()=>window.chapterRetry.video.currentTime)).toBeCloseTo(scenario==='gap'?1:0,1);
      expect(await page.evaluate(()=>window.chapterRetry.attempts)).toEqual([2]);
      await root.getByRole('combobox',{name:'Playback speed'}).focus();
      await expect(select).toHaveValue(scenario==='gap'?'':'0');
      await select.focus();await page.keyboard.press('End');
      await expect.poll(()=>page.evaluate(()=>window.chapterRetry.attempts)).toEqual([2,2]);
      await expect.poll(()=>page.evaluate(()=>window.chapterRetry.video.currentTime)).toBeCloseTo(2,1);
      await expect(select).toHaveValue('2');
      await expect(root.locator('[data-vp=status]')).toBeHidden();
      expect(await page.evaluate(()=>window.chapterRetry.changes)).toEqual([{trusted:true,value:'2'},{trusted:true,value:'2'}]);
    }finally{
      await page.evaluate(()=>{
        const {root,video,view,player}=window.chapterRetry;
        try{view.destroy()}finally{try{player.destroy()}finally{video.removeAttribute('src');video.load();root.remove()}}
      });
    }
  });
}

for(const scenario of ['newer','newer-same','draft','metadata','close','source','destroy']){
  test('a retired chapter rejection cannot overwrite a newer selection: '+scenario,async({page})=>{
    await page.addStyleTag({url:'/src/styles.css'});
    await page.evaluate(async()=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {mountVideoView}=await import('/src/view.js');
      const root=document.createElement('div'),video=document.createElement('video');
      root.id='chapter-retirement';root.style.width='640px';root.append(video);document.body.append(root);
      let state={currentTime:10,duration:100,paused:true,ended:false,volume:1,muted:false,playbackRate:1};
      const requests=[],listeners=new Set();
      const player=createVideoPlayer({getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},setPlaybackRate(){},
        seek(time){return new Promise((resolve,reject)=>requests.push({time,fail:()=>reject(Error('Retired chapter failure')),
          finish:()=>{state={...state,currentTime:time};for(const fn of listeners)fn();resolve()}}))}});
      const chapters=[{start:0,title:'Opening'},{start:20,title:'Second'},{start:40,title:'Third'}];
      const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,chapters});
      window.chapterRetirement={root,video,view,player,requests,chapters};
    });
    const root=page.locator('#chapter-retirement'),select=root.getByRole('combobox',{name:'Chapter'}),settings=root.getByRole('button',{name:'Settings'});
    try{
      await expect(root.getByRole('slider',{name:'Seek'})).toBeEnabled();await settings.click();
      await expect(select).toHaveValue('0');await select.focus();await page.keyboard.press('ArrowDown');
      await expect.poll(()=>page.evaluate(()=>window.chapterRetirement.requests.map(r=>r.time))).toEqual([20]);
      await expect(select).toHaveValue('20'); // pending command has not yet changed state
      if(scenario==='newer'||scenario==='newer-same'){
        await page.keyboard.press('End');
        await expect.poll(()=>page.evaluate(()=>window.chapterRetirement.requests.map(r=>r.time))).toEqual([20,40]);
        if(scenario==='newer-same'){
          await page.keyboard.press('ArrowUp');
          await expect.poll(()=>page.evaluate(()=>window.chapterRetirement.requests.map(r=>r.time))).toEqual([20,40,20]);
        }
      }else if(scenario==='draft'){
        // Match the existing tentative focused edit contract: no change event.
        await select.evaluate(el=>{el.value='40'});
      }else if(scenario==='metadata'){
        await page.evaluate(()=>window.chapterRetirement.view.setMetadata({chapters:window.chapterRetirement.chapters.map(c=>({...c,title:'New '+c.title}))}));
        await expect(select.locator('option[value="20"]')).toHaveText('0:20 · New Second');
        await select.focus();await select.evaluate(el=>{el.value='20'});
      }else if(scenario==='close'||scenario==='source'){
        if(scenario==='source')await page.evaluate(()=>window.chapterRetirement.video.dispatchEvent(new Event('loadstart')));
        else await settings.click();
        await expect(settings).toHaveAttribute('aria-expanded','false');
        await expect(root.getByRole('slider',{name:'Seek'})).toBeEnabled();await settings.click();
        await expect(select).toHaveValue('0');
        await select.focus();await select.evaluate(el=>{el.value='20'});
      }else{
        await page.evaluate(()=>window.chapterRetirement.view.destroy());
      }
      await page.evaluate(async()=>{window.chapterRetirement.requests[0].fail();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
      if(scenario==='destroy'){
        await expect(root.locator('.vp-layer')).toHaveCount(0);
      }else{
        await expect(select).toHaveValue(scenario==='newer'||scenario==='draft'?'40':'20');
        await expect(select).toBeFocused();
        await expect(settings).toHaveAttribute('aria-expanded','true');
        if(scenario==='newer'||scenario==='newer-same'){
          const same=scenario==='newer-same';
          await page.evaluate(same=>window.chapterRetirement.requests[same?2:1].finish(),same);
          await expect(root.locator('[data-vp=current]')).toHaveText(same?'0:20':'0:40');
          await expect(select).toHaveValue(same?'20':'40');
          if(same)await page.evaluate(()=>window.chapterRetirement.requests[1].fail());
        }
      }
    }finally{
      await page.evaluate(()=>{
        const {root,view,player}=window.chapterRetirement;
        try{view.destroy()}finally{player.destroy();root.remove()}
      });
    }
  });
}

test('display toggles require an observed active or inactive state',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {inspectDisplayControls}=await import('/browser/display-controls-scenario.mjs');
    return inspectDisplayControls(document);
  });
  const {expectedDisplayControls}=await import('./display-controls-scenario.mjs');
  expect(result).toEqual(expectedDisplayControls);
});

test('image and sprite previews fit the player without cropping or changing their timeline anchor',async({page})=>{
  await page.addStyleTag({url:'/src/styles.css'});
  await page.route('**/preview-fit.svg',route=>route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="370" height="160"><rect width="160" height="90" fill="red"/><rect x="160" width="90" height="80" fill="lime"/><rect x="160" y="80" width="90" height="80" fill="blue"/><rect x="250" width="120" height="120" fill="red"/></svg>`}));
  await page.route('**/preview-fit-portrait.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"><rect width="90" height="160" fill="lime"/></svg>'}));
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const {parseVideoThumbnails}=await import('/src/thumbnails.js');
    document.body.style.cssText='margin:0;padding:24px';
    document.querySelector('#media').remove();
    const root=document.createElement('div'),video=document.createElement('video');
    root.id='preview-fit';root.append(video);document.body.append(root);
    const player=createVideoPlayer({getState:()=>({paused:true,ended:false,currentTime:0,duration:30,playbackRate:1}),subscribe:()=>()=>{},play(){},pause(){},seek(){},setPlaybackRate(){}});
    const thumbnails=parseVideoThumbnails('WEBVTT\n\n00:00.000 --> 00:10.000\npreview-fit.svg#xywh=0,0,160,90\n\n00:10.000 --> 00:20.000\npreview-fit.svg#xywh=160,0,90,160\n\n00:20.000 --> 00:30.000\npreview-fit.svg#xywh=250,0,120,120',{baseURL:location.origin+'/index.vtt'});
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,thumbnails});
    window.previewFit={root,view,player,thumbnails,destroy(){view.destroy();player.destroy();root.remove()}};
  });
  const root=page.locator('#preview-fit'),seek=root.getByRole('slider',{name:'Seek'}),image=root.locator('[data-vp=preview-image]');
  try{
    await expect(seek).toBeEnabled();
    for(const viewport of [375,1280]){
      await page.setViewportSize({width:viewport,height:950});
      for(const width of [320,400,640]){
        await page.mouse.move(2,2);
        await root.evaluate((el,w)=>el.style.width=`${w}px`,Math.min(width,viewport-48));
        const box=await seek.boundingBox();
        for(const [fraction,w,h] of [[.02,160,90],[.18,160,90],[.5,90,160],[.82,120,120],[.98,120,120]]){
          const x=box.x+box.width*fraction;
          await page.mouse.move(x,box.y+box.height/2);
          await expect(image).toBeVisible();
          const actual=await root.evaluate((el)=>{
            const rect=selector=>el.querySelector(selector).getBoundingClientRect().toJSON();
            return {root:el.getBoundingClientRect().toJSON(),preview:rect('[data-vp=preview]'),image:rect('[data-vp=preview-image]'),time:rect('[data-vp=preview-time]')};
          });
          const {root:r,preview:p,image:i,time:t}=actual;
          // The natural aspect includes the existing decorative border, and no
          // portion of the selected image or its timestamp may leave the player.
          expect.soft(i.top,`${viewport}/${width}/${fraction}`).toBeGreaterThanOrEqual(r.top-.5);
          expect.soft(i.bottom).toBeLessThanOrEqual(t.top+.5);
          expect.soft(t.bottom).toBeLessThanOrEqual(r.bottom+.5);
          expect.soft(Math.abs(i.width-i.height*w/h)).toBeLessThan(.5);
          expect.soft(Math.abs((i.left+i.right-p.left-p.right)/2)).toBeLessThan(.5);
          expect.soft(Math.abs((p.left+p.right)/2-Math.min(box.x+box.width-p.width/2,Math.max(box.x+p.width/2,x)))).toBeLessThan(1.1);
          const availableHeight=p.bottom-r.top-(p.height-i.height);
          expect.soft(i.width).toBeCloseTo(Math.min(p.width,availableHeight*w/h),0);
          if(viewport===1280&&width===320&&fraction===.5){
            const png=await image.screenshot();
            const pixels=await page.evaluate(async data=>{
              const img=new Image();img.src=`data:image/png;base64,${data}`;await img.decode();
              const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;
              const context=canvas.getContext('2d');context.drawImage(img,0,0);
              return [.25,.75].map(y=>Array.from(context.getImageData(Math.floor(img.width/2),Math.floor(img.height*y),1,1).data));
            },png.toString('base64'));
            expect.soft(pixels[0][1]).toBeGreaterThan(pixels[0][2]+40);
            expect.soft(pixels[1][2]).toBeGreaterThan(pixels[1][1]+40);
          }
        }
      }
    }
    await expect(root.locator('[data-vp=preview-video]')).toHaveCount(0);
    // Keep the seek track in place while the host changes the height above it.
    await page.mouse.move(2,2);
    await page.evaluate(()=>{
      const {root,view,thumbnails}=window.previewFit;
      view.setMetadata({thumbnails,chapters:[{start:0,title:'A chapter'}]});
      root.style.cssText='position:absolute;left:24px;bottom:24px;width:320px;height:360px';
    });
    await seek.hover();
    await expect(image).toBeVisible();
    await expect(root.locator('[data-vp=preview-chapter]')).toHaveText('A chapter');
    const dimension=()=>image.evaluate(el=>el.getBoundingClientRect().width);
    const fullWidth=await dimension();
    await root.evaluate(el=>el.style.height='180px');
    await expect.poll(dimension).toBeLessThan(fullWidth-20);
    expect(await image.evaluate(el=>el.getBoundingClientRect().top-el.closest('.vp-player').getBoundingClientRect().top)).toBeGreaterThanOrEqual(-.5);
    const tinyHeight=await root.evaluate(el=>{
      const r=el.getBoundingClientRect(),p=el.querySelector('[data-vp=preview]').getBoundingClientRect(),i=el.querySelector('[data-vp=preview-image]').getBoundingClientRect();
      return r.height-(p.top-r.top+i.height)+1;
    });
    await root.evaluate((el,height)=>el.style.height=`${height}px`,tinyHeight);
    await expect(image).toBeHidden();
    await expect(root.locator('[data-vp=preview-time]')).toBeVisible();
    await expect(root.locator('[data-vp=preview-chapter]')).toBeVisible();
    await root.evaluate(el=>el.style.height='360px');
    await expect(image).toBeVisible();
    await expect.poll(dimension).toBeCloseTo(fullWidth,0);
    // The host can keep the same width while the viewport changes the preview's
    // CSS width and the number of lines occupied by its chapter title.
    await page.mouse.move(2,2);
    await page.evaluate(()=>{
      const {root,view,thumbnails}=window.previewFit;
      view.setMetadata({thumbnails,chapters:[{start:0,title:'A chapter with a longer title'}]});
      root.style.height='180px';
    });
    await seek.hover();
    await expect(image).toBeVisible();
    const beforeViewport=await dimension();
    await page.setViewportSize({width:375,height:950});
    await expect.poll(dimension).toBeLessThan(beforeViewport-2);
    await expect(image).toBeVisible();
    expect(await image.evaluate(el=>el.getBoundingClientRect().top-el.closest('.vp-player').getBoundingClientRect().top)).toBeGreaterThanOrEqual(-.5);
    await page.setViewportSize({width:1280,height:950});
    await expect.poll(dimension).toBeCloseTo(beforeViewport,0);
    // Leaving or replacing the current metadata must retire the fitted media.
    await page.mouse.move(2,2);
    await expect(root.locator('[data-vp=preview]')).toBeHidden();
    await root.evaluate(el=>el.style.height='180px');
    await expect(image).toBeHidden();
    await seek.hover();
    await expect(image).toBeVisible();
    await page.evaluate(()=>window.previewFit.view.setMetadata({title:'No thumbnail'}));
    await root.evaluate(el=>el.style.height='360px');
    await expect(image).toBeHidden();
    await page.mouse.move(2,2);
    await page.evaluate(async()=>{
      const {parseVideoThumbnails}=await import('/src/thumbnails.js');
      const {root,view}=window.previewFit;
      view.setMetadata({thumbnails:parseVideoThumbnails('WEBVTT\n\n00:00.000 --> 00:30.000\npreview-fit-portrait.svg',{baseURL:location.origin+'/index.vtt'})});
      root.style.height='180px';
    });
    await seek.hover();
    await expect(image).toBeVisible();
    const standalone=await image.evaluate(el=>{
      const i=el.getBoundingClientRect(),r=el.closest('.vp-player').getBoundingClientRect();return {width:i.width,height:i.height,top:i.top-r.top,crop:el.firstElementChild.style.left};
    });
    expect(standalone.top).toBeGreaterThanOrEqual(-.5);
    expect(Math.abs(standalone.width-standalone.height*90/160)).toBeLessThan(.5);
    expect(standalone.crop).toBe('0%');
  }finally{await page.evaluate(()=>window.previewFit.destroy())}
});

test('decoded preview frames fit the narrow player without moving main playback',async({page})=>{
  await page.setViewportSize({width:1280,height:950});
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    document.querySelector('#media').remove();
    const root=document.createElement('div'),video=document.createElement('video');
    root.id='preview-frame-fit';root.style.width='320px';root.append(video);document.body.append(root);
    const player=createVideoPlayer({getState:()=>({paused:true,ended:false,currentTime:0,duration:4,playbackRate:1}),subscribe:()=>()=>{},play(){},pause(){},seek(){},setPlaybackRate(){}});
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,previewSource:'/.test-media/preview-fit.mp4'});
    window.previewFrameFit={root,view,player,destroy(){view.destroy();player.destroy();root.remove()}};
  });
  const root=page.locator('#preview-frame-fit'),seek=root.getByRole('slider',{name:'Seek'}),frame=root.locator('[data-vp=preview-video]');
  try{
    await expect(seek).toBeEnabled();
    await seek.hover();
    await expect(frame).toBeVisible({timeout:15000});
    await expect.poll(()=>frame.evaluate(el=>el.currentTime)).toBeCloseTo(2,1);
    const result=await frame.evaluate(el=>{
      const root=el.closest('.vp-player'),r=root.getBoundingClientRect(),i=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect();
      return {delta:i.top-r.top,width:i.width,height:i.height,available:p.bottom-r.top-(p.height-i.height),mainTime:root.querySelector(':scope > video').currentTime,mainPaused:root.querySelector(':scope > video').paused};
    });
    expect(result.delta).toBeGreaterThanOrEqual(-.5);
    expect(result.width).toBeCloseTo(result.available*16/9,0);
    expect(result.width/result.height).toBeCloseTo(16/9,2);
    expect(result.mainTime).toBe(0);expect(result.mainPaused).toBe(true);
    await page.mouse.move(2,2);
    await expect(frame).toBeHidden();
  }finally{await page.evaluate(()=>window.previewFrameFit.destroy())}
});

test('video view controls stay controlled when the embedding form resets',async({page})=>{
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const form=document.createElement('form'),host=document.createElement('input'),reset=document.createElement('button'),
      root=document.createElement('div'),video=document.createElement('video');
    form.id='view-host-form';host.name='host';host.defaultValue='host default';host.value='changed host';
    reset.type='reset';reset.textContent='Reset host';root.style.width='640px';root.style.height='360px';
    root.append(video);form.append(host,reset,root);document.body.append(form);
    const state={currentTime:42,duration:120,volume:.35,playbackRate:1.5,live:false,paused:true,muted:false};
    const listeners=new Set(),commands=[];let selected='high',release;
    const player=createVideoPlayer({
      getState:()=>state,subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
      play(){},pause(){},seek(value){commands.push(['seek',value])},setVolume(value){commands.push(['volume',value])},
      setMuted(value){commands.push(['mute',value])},setPlaybackRate(value){commands.push(['rate',value])},
      getPlaybackRates:()=>[.5,1,1.5,2],
      getQualities:()=>['auto','high','low'].map(id=>({id,label:id,active:id===selected})),
      setQuality(id){commands.push(['quality',id]);return new Promise(resolve=>{release=()=>{selected=id;resolve()}})},
      getAudioTracks:()=>[{id:'a',label:'A',language:'en',active:false},{id:'b',label:'B',language:'fr',active:true}],
      setAudioTrack(id){commands.push(['audio',id])},
      getTextTracks:()=>[{id:'a',label:'A',language:'en',kind:'subtitles',active:false},{id:'b',label:'B',language:'fr',kind:'subtitles',active:true}],
      setTextTrack(id){commands.push(['captions',id])}
    });
    const view=mountVideoView(root,player,{video,hideDelay:0,settingsRefreshInterval:60000,
      chapters:[{start:0,title:'Start'},{start:20,title:'Middle'}]});
    const slot=document.createElement('input');slot.name='slot';slot.defaultValue='slot default';slot.value='changed slot';
    view.slots.trailing.append(slot);
    const fields=[...root.querySelectorAll('input[data-vp],select[data-vp]')];
    const read=()=>Object.fromEntries(fields.map(field=>[field.dataset.vp,field.value]));
    const resetForm=()=>{host.value='changed host';slot.value='changed slot';form.reset();return {controls:read(),host:host.value,slot:slot.value}};
    window.viewFormFixture={player,view,form,host,slot,fields,read,resetForm,commands,complete(){release()}};
  });
  const form=page.locator('#view-host-form'),reset=form.getByRole('button',{name:'Reset host'}),
    quality=form.getByRole('combobox',{name:'Quality'}),settings=form.getByRole('button',{name:'Settings'});
  const expected={seek:'42',volume:'0.35',chapter:'20',rate:'1.5',quality:'high',audio:'b',captions:'b'};
  const read=()=>page.evaluate(()=>window.viewFormFixture.read());
  const resetForm=()=>page.evaluate(()=>window.viewFormFixture.resetForm());
  try{
    await expect(form.getByRole('slider',{name:'Seek'})).toHaveValue('42');
    await settings.click();
    await expect.poll(read).toEqual(expected);
    // A native form.reset() leaves focus and the disclosure untouched.
    expect(await resetForm()).toEqual({controls:expected,host:'host default',slot:'slot default'});
    expect(await page.evaluate(()=>window.viewFormFixture.commands)).toEqual([]);
    await quality.selectOption('low');
    await expect(quality).toHaveAttribute('aria-busy','true');
    const pending={...expected,quality:'low'};
    expect(await resetForm()).toEqual({controls:pending,host:'host default',slot:'slot default'});
    await expect(quality).toHaveAttribute('aria-busy','true');
    expect(await page.evaluate(()=>window.viewFormFixture.commands)).toEqual([['quality','low']]);
    await page.evaluate(()=>window.viewFormFixture.complete());
    await expect(quality).not.toHaveAttribute('aria-busy');
    await expect.poll(read).toEqual(pending);
    // The host's own reset button and controls, including a consumer-owned
    // input mounted into a view slot, still use their native form owner.
    await form.locator('input[name=host]').fill('changed again');
    await form.locator('input[name=slot]').fill('changed again');
    await reset.click();
    await expect(form.locator('input[name=host]')).toHaveValue('host default');
    await expect(form.locator('input[name=slot]')).toHaveValue('slot default');
    await expect(form.getByRole('slider',{name:'Seek'})).toHaveValue('42');
    await expect(form.getByRole('slider',{name:'Volume'})).toHaveValue('0.35');
    expect(await page.evaluate(()=>{
      const {fields,form,host,slot,commands}=window.viewFormFixture;
      return {owned:fields.filter(field=>field.form===form).length,hostOwned:host.form===form,slotOwned:slot.form===form,commands};
    })).toEqual({owned:0,hostOwned:true,slotOwned:true,commands:[['quality','low']]});
  }finally{await page.evaluate(()=>{
    const {view,player,form}=window.viewFormFixture;view.destroy();player.destroy();form.remove();
  })}
});

test('native fullscreen owns the target inside shadow trees instead of the retargeted host',async({page})=>{
  for(const mode of ['light','open','closed','nested']){
    const available=await page.evaluate(async mode=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {createNativeProvider}=await import('/src/native.js');
      const wrapper=document.createElement('div'),enter=document.createElement('button');
      enter.id='native-fullscreen-entry';enter.textContent='Enter';wrapper.append(enter);document.body.append(wrapper);
      let tree=wrapper;
      if(mode!=='light'){
        const host=document.createElement('div');wrapper.append(host);
        tree=host.attachShadow({mode:mode==='closed'?'closed':'open'});
        if(mode==='nested'){
          const nested=document.createElement('div');tree.append(nested);
          tree=nested.attachShadow({mode:'closed'});
        }
      }
      const root=document.createElement('div'),other=document.createElement('div'),video=document.createElement('video');
      root.append(video);tree.append(root,other);
      const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:root}));
      const fixture=window.nativeFullscreenFixture={root,other,tree,player,wrapper,enter,events:0,error:null};
      fixture.off=player.subscribe(()=>fixture.events++);
      enter.addEventListener('click',async()=>{
        try{await (fixture.useOther?other.requestFullscreen():player.requestFullscreen())}
        catch(error){fixture.error=String(error)}
      });
      return player.capabilities.fullscreen;
    },mode);
    const entry=page.locator('#native-fullscreen-entry');
    try{
      if(available){
        await entry.click();
        await expect.poll(()=>page.evaluate(()=>window.nativeFullscreenFixture.root.getRootNode().fullscreenElement===window.nativeFullscreenFixture.root)).toBe(true);
        expect(await page.evaluate(async()=>{
          const {root,player}=window.nativeFullscreenFixture;
          return {fullscreen:(await player.getDisplayState()).fullscreen,documentOwns:document.fullscreenElement===root};
        })).toEqual({fullscreen:true,documentOwns:mode==='light'});
        await expect.poll(()=>page.evaluate(()=>window.nativeFullscreenFixture.events)).toBeGreaterThan(0);
        // Re-requesting the current target must not issue another native entry.
        await page.evaluate(()=>window.nativeFullscreenFixture.player.requestFullscreen());
        await page.evaluate(()=>window.nativeFullscreenFixture.player.exitFullscreen());
        await expect.poll(()=>page.evaluate(()=>document.fullscreenElement)).toBeNull();
        expect(await page.evaluate(async()=>(await window.nativeFullscreenFixture.player.getDisplayState()).fullscreen)).toBe(false);

        // A different element in the same tree is not owned by this player.
        await page.evaluate(()=>window.nativeFullscreenFixture.useOther=true);
        await entry.click();
        await expect.poll(()=>page.evaluate(()=>window.nativeFullscreenFixture.other.getRootNode().fullscreenElement===window.nativeFullscreenFixture.other)).toBe(true);
        expect(await page.evaluate(async()=>(await window.nativeFullscreenFixture.player.getDisplayState()).fullscreen)).toBe(false);
        await page.evaluate(()=>window.nativeFullscreenFixture.player.exitFullscreen());
        expect(await page.evaluate(()=>window.nativeFullscreenFixture.other.getRootNode().fullscreenElement===window.nativeFullscreenFixture.other)).toBe(true);
      }
    }finally{
      await page.evaluate(async()=>{
        const {player,off,wrapper}=window.nativeFullscreenFixture;
        try{if(document.fullscreenElement)await document.exitFullscreen()}
        finally{off();player.destroy();wrapper.remove()}
      });
    }
  }
});

test('native view follows fullscreen state and exits from an open shadow root',async({page})=>{
  const available=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const host=document.createElement('div');host.id='shadow-video-view';document.body.append(host);
    const shadow=host.attachShadow({mode:'open'}),style=document.createElement('style');
    style.textContent=await (await fetch('/src/styles.css')).text();
    const root=document.createElement('div'),video=document.createElement('video');
    root.style.width='640px';root.style.height='360px';root.append(video);shadow.append(style,root);
    const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:root}));
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
    window.shadowVideoView={host,root,player,view,shadow};
    return player.capabilities.fullscreen;
  });
  const control=page.locator('#shadow-video-view').locator('[data-vp=fullscreen]');
  try{
    if(available){
      await expect(control).toHaveAccessibleName('Fullscreen');
      await control.click();
      await expect.poll(()=>page.evaluate(()=>window.shadowVideoView.shadow.fullscreenElement===window.shadowVideoView.root)).toBe(true);
      await expect(control).toHaveAccessibleName('Exit fullscreen');
      await control.click();
      await expect.poll(()=>page.evaluate(()=>document.fullscreenElement)).toBeNull();
      await expect(control).toHaveAccessibleName('Fullscreen');
    }else await expect(control).toBeHidden();
  }finally{await page.evaluate(async()=>{
    const {host,player,view}=window.shadowVideoView;
    try{if(document.fullscreenElement)await document.exitFullscreen()}
    finally{view.destroy();player.destroy();host.remove()}
  })}
});

test('native picture-in-picture belongs to the video inside open and closed shadow trees',async({page,browserName})=>{
  test.skip(browserName!=='chromium','Native Picture-in-Picture qualification requires the supported Chromium API');
  const available=await page.evaluate(()=>document.pictureInPictureEnabled===true&&typeof document.exitPictureInPicture==='function'&&typeof HTMLVideoElement.prototype.requestPictureInPicture==='function'&&'pictureInPictureElement' in ShadowRoot.prototype);
  test.skip(!available,'This Chromium environment does not expose native shadow-tree Picture-in-Picture');
  for(const mode of ['light','open','closed','nested']){
    await page.evaluate(async mode=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {createNativeProvider}=await import('/src/native.js');
      const wrapper=document.createElement('div'),enter=document.createElement('button');
      enter.id='native-pip-entry';enter.textContent='Enter';wrapper.append(enter);document.body.prepend(wrapper);
      let tree=wrapper;
      if(mode!=='light'){
        const host=document.createElement('div');wrapper.append(host);
        tree=host.attachShadow({mode:mode==='closed'?'closed':'open'});
        if(mode==='nested'){
          const nested=document.createElement('div');tree.append(nested);
          tree=nested.attachShadow({mode:'closed'});
        }
      }
      const root=document.createElement('div'),video=document.createElement('video'),other=document.createElement('video');
      root.append(video);tree.append(root,other);
      for(const media of [video,other]){
        media.muted=true;media.preload='auto';media.src='/.test-media/fixture.mp4';
      }
      const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:root}));
      const fixture=window.nativePiPFixture={video,other,player,wrapper,enter,events:[],nativeEntries:0,error:null};
      const request=video.requestPictureInPicture.bind(video);
      video.requestPictureInPicture=()=>{fixture.nativeEntries++;return request()};
      for(const name of ['enterpictureinpicture','leavepictureinpicture'])
        video.addEventListener(name,event=>fixture.events.push([name,event.isTrusted]));
      fixture.off=player.subscribe(()=>{fixture.notifications=(fixture.notifications??0)+1});
      enter.addEventListener('click',async()=>{
        try{await (fixture.useOther?other.requestPictureInPicture():player.requestPictureInPicture())}
        catch(error){fixture.error=String(error)}
      });
    },mode);
    const entry=page.locator('#native-pip-entry');
    try{
      await expect.poll(()=>page.evaluate(()=>{const {video,other}=window.nativePiPFixture;return Math.min(video.readyState,other.readyState)}),{timeout:15000}).toBeGreaterThanOrEqual(2);
      const before=await page.evaluate(()=>window.nativePiPFixture.notifications??0);
      await entry.click();
      await expect.poll(()=>page.evaluate(()=>{const {video,error}=window.nativePiPFixture;return error??(video.getRootNode().pictureInPictureElement===video)})).toBe(true);
      expect(await page.evaluate(async()=>{
        const {player,video}=window.nativePiPFixture;
        return {active:(await player.getDisplayState()).pictureInPicture,documentOwns:document.pictureInPictureElement===video};
      })).toEqual({active:true,documentOwns:mode==='light'});
      await expect.poll(()=>page.evaluate(()=>window.nativePiPFixture.events)).toContainEqual(['enterpictureinpicture',true]);
      await expect.poll(()=>page.evaluate(()=>window.nativePiPFixture.notifications)).toBeGreaterThan(before);
      await page.evaluate(()=>window.nativePiPFixture.player.requestPictureInPicture());
      expect(await page.evaluate(()=>window.nativePiPFixture.nativeEntries)).toBe(1);
      const beforeExit=await page.evaluate(()=>window.nativePiPFixture.notifications);
      await page.evaluate(()=>window.nativePiPFixture.player.exitPictureInPicture());
      await expect.poll(()=>page.evaluate(()=>document.pictureInPictureElement)).toBeNull();
      await expect.poll(()=>page.evaluate(()=>window.nativePiPFixture.events)).toContainEqual(['leavepictureinpicture',true]);
      await expect.poll(()=>page.evaluate(()=>window.nativePiPFixture.notifications)).toBeGreaterThan(beforeExit);
      expect(await page.evaluate(async()=>(await window.nativePiPFixture.player.getDisplayState()).pictureInPicture)).toBe(false);

      await page.evaluate(()=>window.nativePiPFixture.useOther=true);
      await entry.click();
      await expect.poll(()=>page.evaluate(()=>{const {other}=window.nativePiPFixture;return other.getRootNode().pictureInPictureElement===other})).toBe(true);
      expect(await page.evaluate(async()=>(await window.nativePiPFixture.player.getDisplayState()).pictureInPicture)).toBe(false);
      await page.evaluate(()=>window.nativePiPFixture.player.exitPictureInPicture());
      expect(await page.evaluate(()=>{const {other}=window.nativePiPFixture;return other.getRootNode().pictureInPictureElement===other})).toBe(true);
    }finally{
      await page.evaluate(async()=>{
        const {player,off,wrapper}=window.nativePiPFixture;
        try{if(document.pictureInPictureElement)await document.exitPictureInPicture()}
        finally{off();player.destroy();wrapper.remove()}
      });
    }
  }
});

test('native view toggles picture-in-picture from an open shadow root',async({page,browserName})=>{
  test.skip(browserName!=='chromium','Native Picture-in-Picture qualification requires the supported Chromium API');
  const available=await page.evaluate(()=>document.pictureInPictureEnabled===true&&typeof document.exitPictureInPicture==='function'&&typeof HTMLVideoElement.prototype.requestPictureInPicture==='function'&&'pictureInPictureElement' in ShadowRoot.prototype);
  test.skip(!available,'This Chromium environment does not expose native shadow-tree Picture-in-Picture');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const host=document.createElement('div');host.id='shadow-pip-view';document.body.prepend(host);
    const shadow=host.attachShadow({mode:'open'}),style=document.createElement('style');
    style.textContent=await (await fetch('/src/styles.css')).text();
    const root=document.createElement('div'),video=document.createElement('video');
    root.style.width='640px';root.style.height='360px';root.append(video);shadow.append(style,root);
    video.muted=true;video.preload='auto';video.src='/.test-media/fixture.mp4';
    const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:root}));
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
    window.shadowPiPView={host,root,player,view,shadow,video};
  });
  const host=page.locator('#shadow-pip-view'),control=host.locator('[data-vp=pip]');
  try{
    await expect.poll(()=>page.evaluate(()=>window.shadowPiPView.video.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
    await host.locator('[data-vp=settings]').click();
    await expect(control).toBeEnabled();
    await expect(control).toHaveAccessibleName('Picture in picture');
    await control.click();
    await expect.poll(()=>page.evaluate(()=>window.shadowPiPView.shadow.pictureInPictureElement===window.shadowPiPView.video)).toBe(true);
    await expect(control).toHaveAccessibleName('Exit picture in picture');
    await control.focus();
    await control.press('Enter');
    await expect.poll(()=>page.evaluate(()=>document.pictureInPictureElement)).toBeNull();
    await expect(control).toHaveAccessibleName('Picture in picture');
  }finally{await page.evaluate(async()=>{
    const {host,player,view}=window.shadowPiPView;
    try{if(document.pictureInPictureElement)await document.exitPictureInPicture()}
    finally{view.destroy();player.destroy();host.remove()}
  })}
});

async function mountRateAcknowledgement(page,mode){
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async mode=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='rate-ack-view';
    root.style.cssText='width:640px;height:360px';root.append(video);document.body.replaceChildren(root);
    let state={paused:true,ended:false,currentTime:8,duration:30,playbackRate:1};
    let holdNext=false,failNext=false,releaseState=null,complete=null,reads=0;
    const commands=[],events=[],listeners=new Set(),emit=()=>{for(const listener of listeners)listener()};
    const native=mode==='native'?createNativeProvider(video):null;
    if(native){
      video.muted=true;video.preload='auto';video.src='/.test-media/fixture.mp4';
      video.addEventListener('ratechange',event=>events.push(['ratechange',event.isTrusted,String(video.playbackRate)]));
    }
    const update=rate=>{state={...state,playbackRate:rate};emit()};
    const provider=native?{
      ...native,getState(){reads++;return native.getState()},
      setPlaybackRate(rate){commands.push(rate);return native.setPlaybackRate(rate)}
    }:{
      getState(){
        reads++;
        if(failNext){failNext=false;return Promise.reject(Error('Rate state unavailable'))}
        if(holdNext){holdNext=false;const old=state;return new Promise(resolve=>{releaseState=()=>{releaseState=null;resolve(old)}})}
        return state;
      },
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},seek(){},loadSource(){update(.75)},
      setPlaybackRate(rate){
        commands.push(rate);
        if(mode==='reject')return Promise.reject(Error('Rate unavailable'));
        if(mode==='deferred')return new Promise(resolve=>{complete=()=>{update(rate);resolve()}});
        if(mode==='state-error')failNext=true;
        update(mode==='adjusted'?1.1:rate);
      }
    };
    const player=createVideoPlayer(provider),view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,settingsRefreshInterval:60000});
    const rate=root.querySelector('[data-vp=rate]');
    rate.addEventListener('input',event=>events.push(['input',event.isTrusted,rate.value]));
    window.rateAckFixture={root,video,player,view,rate,commands,events,mode,
      observed:()=>native?video.playbackRate:state.playbackRate,
      reads:()=>reads,hold(){holdNext=true;emit()},arm(){holdNext=true},held:()=>releaseState!==null,
      release(){releaseState?.()},complete(){complete?.()},update};
  },mode);
  if(mode==='native')await expect.poll(()=>page.evaluate(()=>window.rateAckFixture.video.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
  const root=page.locator('#rate-ack-view'),settings=root.getByRole('button',{name:'Settings'}),rate=root.getByRole('combobox',{name:'Playback speed'});
  await settings.click();
  await expect(rate).toHaveValue('1');
  await page.keyboard.press('Tab');
  await expect(rate).toBeFocused();
  return {root,settings,rate};
}

async function rateAcknowledgementState(page){
  return page.evaluate(()=>{
    const f=window.rateAckFixture;
    return {selected:f.rate.value,observed:f.observed(),commands:f.commands.slice(),events:f.events.slice(),
      held:f.held(),reads:f.reads(),busy:f.rate.hasAttribute('aria-busy'),focused:document.activeElement===f.rate,
      open:!f.root.querySelector('[data-vp=menu]').hidden};
  });
}

async function rateAcknowledgementFrames(page){
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
}

for(const mode of ['native','sync','deferred','adjusted','reject','stale','newer','draft','state-error','reopen','retired']){
  test('focused playback-rate selection reconciles acknowledged state: '+mode,async({page})=>{
    const {root,settings,rate}=await mountRateAcknowledgement(page,mode);
    try{
      const held=['stale','newer','draft','reopen','retired'].includes(mode);
      let heldReads;
      if(held){
        await page.evaluate(()=>window.rateAckFixture.hold());
        await expect.poll(async()=>(await rateAcknowledgementState(page)).held).toBe(true);
        heldReads=(await rateAcknowledgementState(page)).reads;
      }
      await page.keyboard.press('ArrowDown');
      await expect.poll(async()=>(await rateAcknowledgementState(page)).commands).toEqual([1.25]);
      if(mode==='deferred'){
        await expect(rate).toHaveAttribute('aria-busy','true');
        await expect(rate).toHaveValue('1.25');
        await page.keyboard.press('ArrowDown');
        expect(await rateAcknowledgementState(page)).toMatchObject({selected:'1.25',observed:1,commands:[1.25],busy:true,focused:true,open:true});
        await page.evaluate(()=>window.rateAckFixture.complete());
      }
      await expect(rate).not.toHaveAttribute('aria-busy');
      if(mode==='state-error'){
        await expect(root.getByRole('status').filter({hasText:'Rate state unavailable'})).toBeVisible();
        expect(await rateAcknowledgementState(page)).toMatchObject({selected:'1.25',observed:1.25,focused:true,open:true});
        const before=(await rateAcknowledgementState(page)).reads;
        await page.evaluate(()=>window.rateAckFixture.update(1.25));
        await expect.poll(async()=>(await rateAcknowledgementState(page)).reads).toBeGreaterThan(before);
      }
      if(held){
        // A state read admitted before the acknowledged command must not
        // overwrite the requested choice or be mistaken for confirmation.
        await rateAcknowledgementFrames(page);
        expect(await rateAcknowledgementState(page)).toMatchObject({selected:'1.25',observed:1.25,held:true,reads:heldReads,focused:true,open:true});
        if(mode==='newer'){
          await page.keyboard.press('ArrowDown');
          await expect.poll(async()=>(await rateAcknowledgementState(page)).commands).toEqual([1.25,1.5]);
          await expect(rate).toHaveValue('1.5');
        }else if(mode==='draft'){
          // Model a focused, uncommitted native select choice separately
          // from a trusted committed change event.
          await rate.evaluate(element=>{element.value='1.75'});
        }
        if(mode==='reopen'){
          await page.keyboard.press('Escape');
          await expect(settings).toHaveAttribute('aria-expanded','false');
          await settings.click();
          await expect(rate).toHaveValue('1.25');
          await page.keyboard.press('Tab');
          await expect(rate).toBeFocused();
        }
        if(mode==='retired'){
          await page.evaluate(()=>window.rateAckFixture.player.loadSource({kind:'native',src:'/next.mp4'}));
          await expect(settings).toHaveAttribute('aria-expanded','false');
          await settings.click();
          await expect(rate).toHaveValue('0.75');
          await page.keyboard.press('Tab');
          await expect(rate).toBeFocused();
          await page.evaluate(()=>window.rateAckFixture.release());
          await rateAcknowledgementFrames(page);
          expect(await rateAcknowledgementState(page)).toMatchObject({selected:'0.75',observed:.75,focused:true,open:true,commands:[1.25]});
          return;
        }
        const before=(await rateAcknowledgementState(page)).reads;
        expect(before).toBe(heldReads);
        // Observe the obsolete read's publication while the new, valid
        // read is deliberately held. A transient stale rollback cannot
        // hide behind a fast subsequent state observation.
        await page.evaluate(()=>{window.rateAckFixture.arm();window.rateAckFixture.release()});
        await expect.poll(async()=>{const {held,reads}=await rateAcknowledgementState(page);return held&&reads===before+1}).toBe(true);
        await rateAcknowledgementFrames(page);
        expect(await rateAcknowledgementState(page)).toMatchObject({selected:mode==='newer'?'1.5':mode==='draft'?'1.75':'1.25',held:true,reads:before+1,focused:true,open:true});
        await page.evaluate(()=>window.rateAckFixture.release());
      }
      const observed=mode==='adjusted'?1.1:mode==='reject'?1:mode==='newer'?1.5:1.25;
      const selected=mode==='draft'?'1.75':String(observed);
      await rateAcknowledgementFrames(page);
      await expect.poll(async()=>{const {selected,observed,focused,open}=await rateAcknowledgementState(page);return {selected,observed,focused,open}}).toEqual({selected,observed,focused:true,open:true});
      // This remains a real focus/draft contract, not simply a transient
      // value before the asynchronous frame and menu observations settle.
      await rateAcknowledgementFrames(page);
      expect(await rateAcknowledgementState(page)).toMatchObject({selected,observed,focused:true,open:true,busy:false});
      if(mode==='reject')await expect(root.getByRole('status').filter({hasText:'Rate unavailable'})).toBeVisible();
      if(mode==='native'){
        expect(await page.evaluate(async()=>(await window.rateAckFixture.player.getState()).playbackRate)).toBe(1.25);
        expect((await rateAcknowledgementState(page)).events).toContainEqual(['ratechange',true,'1.25']);
      }
      expect((await rateAcknowledgementState(page)).events).toContainEqual(['input',true,'1.25']);
      if(mode==='draft'){
        expect((await rateAcknowledgementState(page)).commands).toEqual([1.25]);
        await page.keyboard.press('Escape');
        await expect(settings).toHaveAttribute('aria-expanded','false');
        await settings.click();
        await expect(rate).toHaveValue('1.25');
      }
    }finally{await page.evaluate(()=>{const f=window.rateAckFixture;f.view.destroy();f.player.destroy();f.release();f.root.remove()})}
  });
}

for(const mode of ['time','video','image']){
  test('stationary preview follows replacement chapter metadata without reloading '+mode,async({page})=>{
    await page.addStyleTag({url:'/src/styles.css'});
    let imageRequests=0;
    await page.route('**/chapter-hover.svg',route=>{
      imageRequests++;
      return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="green"/></svg>'});
    });
    await page.evaluate(async mode=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {createNativeProvider}=await import('/src/native.js');
      const {mountVideoView}=await import('/src/view.js');
      const {parseVideoThumbnails}=await import('/src/thumbnails.js');
      const video=document.querySelector('video'),root=document.createElement('div');
      root.id='chapter-hover-view';root.style.cssText='width:320px;height:340px';root.append(video);document.body.replaceChildren(root);
      video.muted=true;video.preload='auto';
      const player=createVideoPlayer(createNativeProvider(video));
      await player.loadSource({kind:'native',src:'/.test-media/fixture.mp4'});
      const previewSource=mode==='video'?'/.test-media/fixture.mp4':null;
      const thumbnails=mode==='image'?parseVideoThumbnails('WEBVTT\n\n00:00.000 --> 00:12.000\nchapter-hover.svg',{baseURL:location.origin+'/browser/index.vtt'}):null;
      const metadata={previewSource,thumbnails};
      const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,...metadata,chapters:[{start:0,title:'Old chapter'},{start:6,title:'Tail'}]});
      const pointerEvents=[],mediaEvents=[];
      root.querySelector('[data-vp=timeline]').addEventListener('pointermove',event=>pointerEvents.push(event.isTrusted));
      window.chapterHover={root,video,player,view,metadata,pointerEvents,mediaEvents,
        replace(chapters){view.setMetadata({title:'Changed title',...metadata,chapters})},
        capture(){
          const media=root.querySelector(mode==='video'?'[data-vp=preview-video]':'[data-vp=preview-img]');
          this.media=media;this.mediaTime=mode==='video'?media.currentTime:null;this.mediaSrc=mode==='time'?null:media.currentSrc;
          if(mode!=='time')for(const name of ['loadstart','seeking','seeked','load','error'])
            media.addEventListener(name,event=>mediaEvents.push(event.type));
        },
        inspect(){
          const media=root.querySelector(mode==='video'?'[data-vp=preview-video]':'[data-vp=preview-img]');
          const preview=root.querySelector('[data-vp=preview]'),caption=root.querySelector('[data-vp=preview-chapter]');
          return {previewVisible:!preview.hidden,chapter:caption.textContent,chapterVisible:!caption.hidden,
            time:root.querySelector('[data-vp=preview-time]').textContent,
            mediaSame:media===this.media,mediaTime:mode==='video'?media.currentTime:null,mediaSrc:mode==='time'?null:media.currentSrc,
            capturedTime:this.mediaTime,capturedSrc:this.mediaSrc,mediaEvents:mediaEvents.slice(),pointerEvents:pointerEvents.slice(),
            mainTime:video.currentTime,mainPaused:video.paused};
        }
      };
    },mode);
    const root=page.locator('#chapter-hover-view'),seek=root.getByRole('slider',{name:'Seek'});
    const preview=root.locator('[data-vp=preview]'),caption=root.locator('[data-vp=preview-chapter]'),time=root.locator('[data-vp=preview-time]');
    const media=root.locator(mode==='video'?'[data-vp=preview-video]':'[data-vp=preview-image]');
    try{
      await expect(seek).toBeEnabled({timeout:15000});
      const box=await seek.boundingBox();
      await page.mouse.move(box.x+box.width*.3,box.y+box.height/2);
      await expect(preview).toBeVisible();
      await expect(caption).toHaveText('Old chapter');
      if(mode==='time')await expect(root.locator('[data-vp=preview-video]')).toHaveCount(0);
      else await expect(media).toBeVisible({timeout:15000});
      const timestamp=await time.textContent();
      await page.evaluate(()=>window.chapterHover.capture());
      const renamed='Current chapter with a longer replacement title';
      await page.evaluate(title=>window.chapterHover.replace([{start:0,title},{start:6,title:'Tail'}]),renamed);
      await expect(caption).toHaveText(renamed);
      await expect(caption).toBeVisible();
      await expect(preview).toBeVisible();
      await expect(time).toHaveText(timestamp);
      if(mode!=='time'){
        await expect(media).toBeVisible();
        const top=await media.evaluate(el=>el.getBoundingClientRect().top-el.closest('.vp-player').getBoundingClientRect().top);
        expect(top).toBeGreaterThanOrEqual(-.5);
      }
      await page.evaluate(()=>window.chapterHover.replace([{start:6,title:'Only a later chapter'}]));
      await expect(caption).toBeHidden();
      await expect(caption).toHaveText('');
      await expect(preview).toBeVisible();
      await expect(time).toHaveText(timestamp);
      if(mode!=='time')await expect(media).toBeVisible();
      // No new pointer event, load or seek may be needed just to update
      // the chapter text at the already requested preview position.
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const settled=await page.evaluate(()=>window.chapterHover.inspect());
      expect(settled).toMatchObject({previewVisible:true,chapter:'',chapterVisible:false,time:timestamp,mediaSame:true,
        mediaTime:settled.capturedTime,mediaSrc:settled.capturedSrc,mediaEvents:[],pointerEvents:[true],mainTime:0,mainPaused:true});
      expect(imageRequests).toBe(mode==='image'?1:0);
      if(mode!=='time'){
        await page.evaluate(()=>window.chapterHover.view.setMetadata({previewSource:'/.test-media/fixture-bunny.mp4'}));
        await expect(preview).toBeHidden();
      }
    }finally{await page.evaluate(()=>{const f=window.chapterHover;f.view.destroy();f.player.destroy();f.root.remove()})}
  });
}

for(const end of ['pointercancel','window blur','combined inputs'])test(`volume keeps the draft until its pointer ends even without CSS activation: ${end}`,async({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.body.appendChild(document.createElement('div'));
    root.id='volume-pointer';
    const video=root.appendChild(document.createElement('video'));
    video.volume=.5;
    const player=createVideoPlayer(createNativeProvider(video));
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
    window.volumePointerTest={video,player,view};
  });
  const root=page.locator('#volume-pointer'),volume=root.locator('[data-vp=volume]');
  try{
    await expect(volume).toHaveValue('0.5');
    await volume.dispatchEvent('pointerdown',{pointerId:41,pointerType:'touch',isPrimary:true,button:0});
    // A mouse and a touch contact can both be primary on the same device.
    if(end==='combined inputs')await volume.dispatchEvent('pointerdown',{pointerId:42,pointerType:'mouse',isPrimary:true,button:0});
    await page.evaluate(()=>{
      const {video}=window.volumePointerTest;
      video.volume=.4;
      video.muted=true;
    });
    // The mute label proves the new media state has already rendered.
    await expect(root.locator('[data-vp=mute]')).toHaveAttribute('aria-label','Unmute');
    await page.locator('body').dispatchEvent('pointerup',{pointerId:42,pointerType:'mouse',isPrimary:true});
    // Allow any refresh scheduled by that release to reach the range.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    expect(await volume.inputValue()).toBe('0.5');
    if(end==='window blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    else await page.locator('body').dispatchEvent('pointercancel',{pointerId:41,pointerType:'touch',isPrimary:true});
    await expect(volume).toHaveValue('0.4');
    await expect(volume).toHaveAttribute('aria-valuetext','40%');
  }finally{await page.evaluate(()=>{const f=window.volumePointerTest;f.view.destroy();f.player.destroy()})}
});

for(const mode of ['native','adjusted','rejected','deferred','external'])test(`volume drag reconciles the observed value on release: ${mode}`,async({page})=>{
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async mode=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    document.body.replaceChildren();
    const root=document.body.appendChild(document.createElement('div')),video=root.appendChild(document.createElement('video'));
    root.id='volume-release';root.style='width:640px;height:360px';video.volume=.5;video.muted=true;video.preload='auto';video.src='/test-media/sintel/trailer.mp4';
    const native=createNativeProvider(video),calls=[],reads=[],events=[];let settle;
    const player=createVideoPlayer({...native,getState(){const value=native.getState();reads.push({volume:value.volume,calls:calls.length});return value},setVolume(value){
      calls.push(value);
      if(mode==='rejected')return Promise.reject(Error('Volume unavailable'));
      if(mode==='deferred')return new Promise(resolve=>{settle=()=>{native.setVolume(.4);resolve()}});
      return native.setVolume(mode==='adjusted'?.4:value);
    }});
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0}),range=root.querySelector('[data-vp=volume]');
    for(const type of ['pointerdown','pointerup','pointercancel','input','change']){
      range.addEventListener(type,event=>events.push({type,trust:event.isTrusted,id:event.pointerId}));
    }
    video.addEventListener('volumechange',event=>events.push({type:'volumechange',trust:event.isTrusted}));
    // Measure the trusted gesture independently of the range's CSS state.
    function inspect(){
      const down=events.find(event=>event.trust&&event.type==='pointerdown');
      const held=!!down&&!events.some(event=>event.trust&&event.id===down.id&&
        (event.type==='pointerup'||event.type==='pointercancel'));
      return {value:Number(range.value),text:range.getAttribute('aria-valuetext'),
        fill:range.style.getPropertyValue('--vp-volume-fill'),native:video.volume,held};
    }
    window.volumeRelease={player,view,video,range,calls,reads,events,settle:()=>settle(),inspect};
  },mode);
  const root=page.locator('#volume-release'),range=root.getByRole('slider',{name:'Volume'}),inspect=()=>page.evaluate(()=>window.volumeRelease.inspect());
  try{
    await expect(range).toBeEnabled();await expect(range).toHaveValue('0.5');
    await expect.poll(()=>page.evaluate(()=>window.volumeRelease.video.readyState)).toBeGreaterThanOrEqual(2);
    const box=await range.boundingBox();await page.mouse.move(box.x+box.width*(mode==='external'?.5:.2),box.y+box.height*.5);await page.mouse.down();
    if(mode==='external')await page.evaluate(()=>{window.volumeRelease.video.volume=.4});
    else await expect.poll(()=>page.evaluate(()=>window.volumeRelease.calls.length)).toBe(1);
    const draft=mode==='external'?.5:await page.evaluate(()=>window.volumeRelease.calls[0]);
    if(mode!=='external')expect(draft).toBeLessThan(.3);
    const confirmed=mode==='native'?draft:mode==='rejected'?.5:.4;
    // WebKit can expose the media element's volume as a single-precision
    // sample. Keep the range, its label and the fill exact in every engine.
    if(mode!=='deferred')await expect.poll(()=>page.evaluate(({value,calls})=>window.volumeRelease.reads.some(read=>
      read.calls===calls&&(read.volume===value||read.volume===Math.fround(value))),{value:confirmed,calls:mode==='external'?0:1})).toBe(true);
    if(mode==='rejected')await expect(root.locator('[data-vp=status]')).toHaveText('Volume unavailable');
    expect(await inspect()).toEqual({value:draft,text:Math.round(draft*100)+'%',fill:draft*100+'%',native:expect.closeTo(mode==='deferred'?.5:confirmed,7),held:true});
    await page.mouse.up();
    if(mode==='deferred')await page.evaluate(()=>window.volumeRelease.settle());
    await expect.poll(inspect).toEqual({value:confirmed,text:Math.round(confirmed*100)+'%',fill:confirmed*100+'%',native:expect.closeTo(confirmed,7),held:false});
    const result=await page.evaluate(()=>({calls:window.volumeRelease.calls,events:window.volumeRelease.events,paused:window.volumeRelease.video.paused}));
    expect(result.calls).toEqual(mode==='external'?[]:[draft]);expect(result.paused).toBe(true);
    for(const type of mode==='external'?['pointerdown','pointerup']:['pointerdown','input','pointerup','change'])expect(result.events.some(event=>event.type===type&&event.trust)).toBe(true);
    if(mode!=='rejected')expect(result.events.some(event=>event.type==='volumechange'&&event.trust)).toBe(true);
  }finally{await page.mouse.up();await page.evaluate(()=>{window.volumeRelease.view.destroy();window.volumeRelease.player.destroy()})}
});

test.describe('touch gestures: seek source ownership',()=>{
  test.use({hasTouch:true,viewport:{width:960,height:640}});
  for(const surface of ['light','closed','iframe'])for(const playing of [false,true])for(const moved of [false,true])test(`an old seek contact cannot seek replacement media (${surface}, ${playing?'playing':'paused'}, ${moved?'move':'release'})`,async({page,browserName})=>{
    test.skip(browserName!=='chromium','Native held touch contact requires Chromium CDP');
    await page.evaluate(async surface=>{
      const {createVideoPlayer}=await import('/src/index.js'),{createNativeProvider}=await import('/src/native.js'),{mountVideoView}=await import('/src/view.js');
      let doc=document,host=doc.createElement('div'),target=host;document.body.replaceChildren(host);
      if(surface==='closed')target=host.attachShadow({mode:'closed'});
      if(surface==='iframe'){
        const frame=doc.createElement('iframe');frame.style='border:0;width:840px;height:560px';frame.srcdoc='<html><body></body></html>';
        await new Promise(resolve=>{frame.onload=resolve;host.append(frame)});doc=frame.contentDocument;target=doc.body;
      }
      const style=doc.createElement('link');style.rel='stylesheet';style.href='/src/styles.css';await new Promise(resolve=>{style.onload=resolve;target.append(style)});
      const root=doc.createElement('div'),video=doc.createElement('video');root.style='position:relative;width:640px;height:360px';video.style='width:640px;height:360px';video.muted=true;video.preload='auto';root.append(video);target.append(root);
      const native=createNativeProvider(video),seeks=[],events=[];
      const player=createVideoPlayer({...native,seek(time){seeks.push({revision:player.sourceRevision,time});return native.seek(time)}});
      await player.loadSource({kind:'native',src:'/.test-media/fixture.mp4?seek-source=first'});
      const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0}),seek=root.querySelector('[data-vp=seek]');
      for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','input','change','keydown'])seek.addEventListener(type,event=>events.push({type,trust:event.isTrusted,revision:player.sourceRevision,id:event.pointerId??null}));
      window.seekOwnership={root,video,player,view,seek,seeks,events,box(){const r=seek.getBoundingClientRect(),frame=doc.defaultView.frameElement?.getBoundingClientRect();return {x:r.x+(frame?.x??0),y:r.y+(frame?.y??0),width:r.width,height:r.height}}};
    },surface);
    const inspect=()=>page.evaluate(()=>{const f=window.seekOwnership;return {time:f.video.currentTime,paused:f.video.paused,ready:f.video.readyState,src:f.video.currentSrc,disabled:f.seek.disabled,value:Number(f.seek.value),revision:f.player.sourceRevision,seeks:f.seeks,events:f.events}});
    const cdp=await page.context().newCDPSession(page);
    try{
      await expect.poll(async()=>{const f=await inspect();return f.ready>=2&&!f.disabled}).toBe(true);
      const initial=await inspect(),box=await page.evaluate(()=>window.seekOwnership.box());
      const x=fraction=>Math.round(box.x+box.width*fraction),y=Math.round(box.y+box.height/2);
      const touch=(type,fraction)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:fraction===undefined?[]:[{x:x(fraction),y,id:0}]});
      await touch('touchStart',.30);await touch('touchMove',.65);
      await expect.poll(async()=>{const f=await inspect();return f.value>7&&f.time===0&&f.seeks.length===0}).toBe(true);
      const first=await inspect(),contact=first.events.find(e=>e.type==='pointerdown');expect(contact).toMatchObject({trust:true,revision:initial.revision});
      await page.evaluate(()=>window.seekOwnership.player.loadSource({kind:'native',src:'/.test-media/fixture-bunny.mp4?seek-source=replacement'}));
      await expect.poll(async()=>{const f=await inspect();return f.ready>=2&&!f.disabled&&f.src.endsWith('?seek-source=replacement')&&f.value===0}).toBe(true);
      if(playing){await page.evaluate(()=>window.seekOwnership.player.play());await expect.poll(async()=>{const f=await inspect();return !f.paused&&f.value>.1}).toBe(true)}
      if(moved)await touch('touchMove',.80);
      await touch('touchEnd');
      await expect.poll(async()=>{const f=await inspect();return f.events.some(e=>e.type==='pointerup'&&e.id===contact.id&&e.revision===initial.revision+1&&e.trust)}).toBe(true);
      // Allow the native release/change sequence and the view's next state render.
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const settled=await inspect();expect(settled.seeks).toEqual([]);expect(settled.paused).toBe(!playing);expect(settled.time).toBeLessThan(3);if(!playing)expect(settled.time).toBe(0);
      expect(Math.abs(settled.value-settled.time)).toBeLessThan(.5);
      if(playing)await page.evaluate(()=>window.seekOwnership.player.pause());
      await page.evaluate(()=>window.seekOwnership.seek.focus());await page.keyboard.press('Home');await page.keyboard.press('ArrowRight');
      await expect.poll(async()=>{const f=await inspect();return f.seeks.at(-1)?.time>0&&f.seeks.at(-1)?.revision===settled.revision}).toBe(true);
      const keyboard=await inspect();
      await touch('touchStart',.35);await touch('touchMove',.45);await touch('touchEnd');
      await expect.poll(async()=>(await inspect()).seeks.length).toBe(keyboard.seeks.length+1);
      const freshTouch=await inspect();expect(freshTouch.seeks.at(-1).time).toBeGreaterThan(4);expect(freshTouch.seeks.at(-1).time).toBeLessThan(7);
      await page.mouse.move(x(.55),y);await page.mouse.down();await page.mouse.move(x(.70),y,{steps:3});await page.mouse.up();
      await expect.poll(async()=>(await inspect()).seeks.length).toBe(freshTouch.seeks.length+1);
      const freshMouse=await inspect();expect(freshMouse.seeks.at(-1).time).toBeGreaterThan(7);expect(freshMouse.seeks.at(-1).time).toBeLessThan(9);
      expect(freshMouse.seeks.every(s=>s.revision===settled.revision)).toBe(true);expect(freshMouse.events.every(e=>e.trust)).toBe(true);expect(freshMouse.paused).toBe(true);
    }finally{await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]}).catch(()=>{});await page.mouse.up();await cdp.detach();await page.evaluate(()=>{const f=window.seekOwnership;f.view.destroy();f.player.destroy()})}
  });
});
