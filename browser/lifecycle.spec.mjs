import {test,expect} from '@playwright/test';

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
