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
      signals.push(options.signal);
      add.call(this,name,handler,options);
      if(name==='pointerup')throw failure;
    };
    let caught=false;
    try{mountVideoView(root,player,{video,autoChapters:false})}catch(error){caught=error===failure}
    finally{video.addEventListener=add}
    const aborted=signals.length===2&&signals.every(signal=>signal.aborted);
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

test('display toggles require an observed active or inactive state',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {inspectDisplayControls}=await import('/browser/display-controls-scenario.mjs');
    return inspectDisplayControls(document);
  });
  const {expectedDisplayControls}=await import('./display-controls-scenario.mjs');
  expect(result).toEqual(expectedDisplayControls);
});
