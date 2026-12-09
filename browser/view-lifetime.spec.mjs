import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
  await page.goto('/browser/streaming.html');
});

test('view restores native controls, DOM and subscriptions even when preview cleanup fails',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');
    root.className='host-class';root.append(video);document.body.append(root);
    video.controls=true;
    const listeners=new Set(),errors=new Set();
    let plays=0;
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:20,playbackRate:1}),
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
      play(){plays++},pause(){},seek(){},setPlaybackRate(){}
    });
    const view=mountVideoView(root,player,{video,autoChapters:false});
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
    next.destroy();player.destroy();root.remove();
    return {caught,restored,released,remounted,plays};
  });
  expect(result).toEqual({caught:true,restored:true,released:true,remounted:true,plays:0});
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
