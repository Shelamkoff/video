import {test,expect} from '@playwright/test';

// These are the public examples from the official YouTube IFrame reference
// and Vimeo Player SDK README, not a local fake or a mocked network response.
const sources={
  youtube:'https://www.youtube.com/watch?v=M7lc1UVf-VE',
  vimeo:'https://player.vimeo.com/video/76979871?h=8272103f6e'
};

for(const kind of ['youtube','vimeo']){
  test('real '+kind+' iframe readiness, controls, playback and ownership',async({page})=>{
    const networkFailures=[];
    page.on('requestfailed',request=>{
      try{
        const host=new URL(request.url()).hostname;
        if(/youtube\.com$|googlevideo\.com$|vimeo\.com$|vimeocdn\.com$/.test(host))networkFailures.push({host,error:request.failure()?.errorText});
      }catch{}
    });
    try{
      await page.goto('/browser/streaming.html');
      if(kind==='youtube'){
        await page.evaluate(()=>{
          window.youtubeReady=new Promise(resolve=>{
            if(window.YT?.Player){resolve();return}
            window.onYouTubeIframeAPIReady=resolve;
          });
        });
        await page.addScriptTag({url:'https://www.youtube.com/iframe_api'});
        await page.waitForFunction(()=>typeof window.YT?.Player==='function',null,{timeout:20000});
      }else{
        await page.addScriptTag({url:'/node_modules/@vimeo/player/dist/player.js'});
        await page.waitForFunction(()=>typeof window.Vimeo?.Player==='function',null,{timeout:15000});
      }
      await page.evaluate(async({kind,source})=>{
        const {openVideoSource}=await import('/src/browser.js');
        const {createYouTubeSourceFactory,createVimeoSourceFactory}=await import('/src/embeds.js');
        document.body.replaceChildren();
        const container=document.createElement('div');container.id='embed-test';container.style.width='640px';
        const marker=document.createElement('span');marker.id='unrelated';marker.textContent='Owned by application';container.append(marker);
        const play=document.createElement('button');play.textContent='Play via SDK';
        const pause=document.createElement('button');pause.textContent='Pause via SDK';
        document.body.append(container,play,pause);
        const factory=kind==='youtube'?createYouTubeSourceFactory(window.YT.Player,{container,timeoutMs:20000}):createVimeoSourceFactory(window.Vimeo.Player,{container,timeoutMs:20000});
        const session=await openVideoSource(source,{factories:{[kind]:factory}});
        const errors=[],commands=[];
        const off=session.player.subscribeErrors(error=>errors.push(error));
        play.addEventListener('click',()=>{session.player.play().then(()=>commands.push('play'),error=>commands.push(String(error)))});
        pause.addEventListener('click',()=>{session.player.pause().then(()=>commands.push('pause'),error=>commands.push(String(error)))});
        window.externalTest={session,errors,commands,off};
      },{kind,source:sources[kind]});
      await expect(page.locator('#embed-test iframe')).toHaveCount(1);
      expect(await page.evaluate(()=>window.externalTest.session.player.sourceRevision)).toBe(0);
      const state=()=>page.evaluate(()=>window.externalTest.session.player.getState());
      await page.evaluate(()=>window.externalTest.session.player.setMuted(true));
      await expect.poll(async()=> (await state()).muted,{timeout:10000}).toBe(true);
      await page.getByRole('button',{name:'Play via SDK'}).click();
      await expect.poll(async()=> (await state()).currentTime??0,{timeout:25000}).toBeGreaterThan(.1);
      await expect.poll(async()=> (await state()).duration??0,{timeout:10000}).toBeGreaterThan(1);
      await page.getByRole('button',{name:'Pause via SDK'}).click();
      await expect.poll(async()=> (await state()).paused,{timeout:10000}).toBe(true);
      await page.evaluate(()=>window.externalTest.session.player.seek(1));
      await expect.poll(async()=> (await state()).currentTime,{timeout:10000}).toBeCloseTo(1,0);
      expect(await page.evaluate(()=>window.externalTest.errors.filter(e=>e.fatal===true))).toEqual([]);
      expect(await page.evaluate(()=>window.externalTest.commands)).toEqual(['play','pause']);
      await page.evaluate(async()=>{window.externalTest.off();await window.externalTest.session.destroy()});
      await expect(page.locator('#embed-test iframe')).toHaveCount(0);
      await expect(page.locator('#unrelated')).toHaveText('Owned by application');
      console.log('External SDK smoke verified: '+kind);
    }finally{
      const evidence=await page.evaluate(()=>window.externalTest?{errors:window.externalTest.errors,commands:window.externalTest.commands}:null).catch(()=>null);
      console.log('External SDK evidence',JSON.stringify({kind,networkFailures:networkFailures.slice(0,20),evidence}));
      await page.evaluate(async()=>{if(window.externalTest){window.externalTest.off();await window.externalTest.session.destroy()}}).catch(()=>{});
    }
  });
}
