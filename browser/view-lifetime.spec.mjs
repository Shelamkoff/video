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
