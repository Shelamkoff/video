import { test, expect } from './view-coverage-fixture.mjs';
test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.vp-title')).toHaveText('Sintel');
  await expect(page.getByRole('slider', { name: 'Seek' })).toBeEnabled({timeout:15000});
});

test('native playback, seek, volume, mute and speed', async ({ page }) => {
  const video = page.locator('#media');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await expect.poll(() => video.evaluate(el => el.currentTime)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(() => video.evaluate(el => el.paused)).toBe(true);
  const seek = page.getByRole('slider', { name: 'Seek' });
  const box = await seek.boundingBox();
  await seek.click({ position: { x: box.width * .5, y: box.height / 2 } });
  await expect.poll(() => video.evaluate(el => el.currentTime)).toBeGreaterThan(4);
  await expect.poll(() => video.evaluate(el => el.currentTime)).toBeLessThan(8);
  const volume = page.getByRole('slider', { name: 'Volume' });
  const volumeBox = await volume.boundingBox();
  await volume.click({ position: { x: volumeBox.width * .3, y: volumeBox.height / 2 } });
  await expect.poll(() => video.evaluate(el => el.volume)).toBeLessThan(.6);
  await page.getByRole('button', { name: 'Mute', exact: true }).click();
  await expect.poll(() => video.evaluate(el => el.muted)).toBe(true);
  await page.getByRole('button', { name: 'Unmute', exact: true }).click();
  await expect.poll(() => video.evaluate(el => el.muted)).toBe(false);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('combobox', { name: 'Playback speed' }).selectOption('1.5');
  await expect.poll(() => video.evaluate(el => el.playbackRate)).toBe(1.5);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-expanded', 'false');
});

test('hover previews the requested real frame without moving playback', async ({ page }) => {
  const video = page.locator('#media');
  const seek = page.getByRole('slider', { name: 'Seek' });
  const box = await seek.boundingBox();
  await seek.hover({ position: { x: box.width * .6, y: box.height / 2 } });
  await expect(page.locator('.vp-preview')).toBeVisible();
  await expect(page.locator('.vp-preview video')).toBeVisible({ timeout: 15000 });
  await expect.poll(() => page.locator('.vp-preview video').evaluate(el => el.currentTime)).toBeGreaterThan(5);
  await expect.poll(() => video.evaluate(el => el.currentTime)).toBe(0);
  await page.locator('.vp-title').hover();
  await expect(page.locator('.vp-preview')).toBeHidden();
});

test('IME and consumed keys leave the settings menu and playback to the active editor', async ({ page }) => {
  const root = page.locator('#player');
  await page.getByRole('button', { name: 'Settings' }).click();
  const menu = page.getByRole('combobox', { name: 'Playback speed' });
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { consumed: true }]) {
    await menu.evaluate((node, flags) => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...flags });
      if (flags.consumed) event.preventDefault();
      node.dispatchEvent(event);
    }, flags);
    await expect(menu).toBeVisible();
  }
  await menu.press('Escape');
  await expect(menu).toBeHidden();
  await root.focus();
  expect(await root.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'm', keyCode: 229, bubbles: true, cancelable: true })))).toBe(true);
});

test('navigation, playlist dialog, keyboard and fullscreen', async ({ page }) => {
  const root = page.locator('#player');
  const video = page.locator('#media');
  await page.getByRole('button', { name: 'Next video' }).click();
  await expect(page.locator('.vp-title')).toHaveText('Big Buck Bunny');
  await page.getByRole('button', { name: 'Previous video' }).click();
  await expect(page.locator('.vp-title')).toHaveText('Sintel');
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Big Buck Bunny', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.locator('.vp-title')).toHaveText('Big Buck Bunny');
  await expect(page.getByRole('slider', { name: 'Seek' })).toBeEnabled();
  await root.focus();
  await page.keyboard.press('m');
  await expect.poll(() => video.evaluate(el => el.muted)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => video.evaluate(el => el.currentTime)).toBeGreaterThan(4);
  const fullscreenAvailable=await page.evaluate(()=>document.fullscreenEnabled!==false&&typeof document.querySelector('#player').requestFullscreen==='function'&&typeof document.exitFullscreen==='function');
  if(fullscreenAvailable){
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('player');
    await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
  }else{
    await expect(page.getByRole('button',{name:'Fullscreen',exact:true})).toBeHidden();
  }
});

test('responsive controls stay inside player and settings remain usable', async ({ page }, testInfo) => {
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    const result = await page.locator('#player').evaluate(root => {
      const box = root.getBoundingClientRect();
      const controls = Array.from(root.querySelectorAll('.vp-controls button:not([hidden]), .vp-volume, .vp-seek')).filter(el => el.getClientRects().length);
      return {
        noPageOverflow: document.documentElement.scrollWidth <= innerWidth,
        controlsFit: controls.every(el => { const r = el.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1 && r.bottom <= box.bottom + 1; }),
        groupsSeparate: (() => { const left = root.querySelector('.vp-left').getBoundingClientRect(), center = root.querySelector('.vp-center').getBoundingClientRect(), right = root.querySelector('.vp-right').getBoundingClientRect(); return left.right <= center.left + 1 && center.right <= right.left + 1; })()
      };
    });
    expect(result).toEqual({ noPageOverflow: true, controlsFit: true, groupsSeparate: true });
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('combobox', { name: 'Playback speed' })).toBeVisible();
    await page.getByRole('combobox', { name: 'Playback speed' }).selectOption('1.25');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: testInfo.outputPath('player-' + width + '.png') });
  }
});

test('view can be independently destroyed and mounted again', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { createVideoPlayer } = await import('/src/index.js');
    const { createNativeProvider } = await import('/src/native.js');
    const { mountVideoView } = await import('/src/view.js');
    const root = document.createElement('div');
    const video = document.createElement('video');
    root.append(video);
    video.controls = true;
    document.body.append(root);
    const player = createVideoPlayer(createNativeProvider(video, { fullscreenTarget: root }));
    const first = mountVideoView(root, player, { video, title: '<script>literal</script>' });
    const text = root.querySelector('.vp-title').textContent;
    const custom = video.controls === false;
    first.destroy();
    first.destroy();
    const restored = video.controls && !root.classList.contains('vp-player') && !root.querySelector('.vp-layer') && !root.hasAttribute('tabindex');
    const second = mountVideoView(root, player, { video });
    const mounted = root.querySelectorAll('.vp-layer').length === 1;
    second.destroy();
    player.destroy();
    root.remove();
    return { text, custom, restored, mounted };
  });
  expect(result).toEqual({ text: '<script>literal</script>', custom: true, restored: true, mounted: true });
});

test('playlist selects real media and advances on native ended without rebuilding the player', async ({ page }) => {
  const video = page.locator('#media');
  await video.evaluate(el => { el.muted = true; });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await video.evaluate(el => { el.currentTime = el.duration - .18; });
  await expect(page.locator('.vp-title')).toHaveText('Big Buck Bunny', { timeout: 15000 });
  await expect.poll(() => video.evaluate(el => el.currentSrc)).toContain('/bunny/trailer.mp4');
  await expect.poll(() => video.evaluate(el => el.paused)).toBe(false);
  await expect.poll(() => video.evaluate(el => el.currentTime)).toBeGreaterThan(0);
  await expect(page.locator('#player')).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(() => video.evaluate(el => el.paused)).toBe(true);
  await page.getByRole('button', { name: 'Previous video' }).click();
  await expect(page.locator('.vp-title')).toHaveText('Sintel');
  await expect.poll(() => video.evaluate(el => el.currentSrc)).toContain('/sintel/trailer.mp4');
  await expect.poll(() => video.evaluate(el => el.paused)).toBe(true);
});

test('native loading status and fatal media error remain accessible without replacing controls',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'), video=document.createElement('video');
    root.append(video);document.body.append(root);
    let buffering=true;
    const listeners=new Set(), errors=new Set();
    const provider={getState:()=>({paused:false,ended:false,currentTime:0,duration:20,volume:1,muted:false,playbackRate:1,buffering}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},play(){},pause(){}};
    const p=createVideoPlayer(provider),view=mountVideoView(root,p,{video});
    const flush=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    await flush();
    const shown=!root.querySelector('.vp-loading').hidden;
    buffering=false;for(const listener of listeners)listener();
    await flush();await flush();
    const cleared=root.querySelector('.vp-loading').hidden;
    for(const listener of errors)listener({provider:'test',code:'fail',message:'Decode failed',fatal:true});
    const message=root.querySelector('.vp-status').textContent;
    view.destroy();p.destroy();root.remove();
    return {shown,cleared,message,subscriptions:listeners.size+errors.size};
  });
  expect(result).toEqual({shown:true,cleared:true,message:'Decode failed',subscriptions:0});
});

test('chapters mark timeline, show preview names, seek by chapter and reset on metadata replacement', async ({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'), video=document.createElement('video');
    root.id='chapter-test';
    video.src=document.querySelector('#media').src;
    root.append(video);document.querySelector('.demo').append(root);
    const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:root}));
    const view=mountVideoView(root,player,{video,chapters:[{start:0,title:'Opening'},{start:6,title:'Act two'}]});
    window.chapterTest={view,player};
  });
  const root=page.locator('#chapter-test');
  const seek=root.getByRole('slider',{name:'Seek'});
  await expect(seek).toBeEnabled();
  await expect(root.locator('.vp-markers span')).toHaveCount(1);
  const box=await seek.boundingBox();
  await seek.hover({position:{x:box.width*.75,y:box.height/2}});
  await expect(root.locator('.vp-preview-chapter')).toHaveText('Act two');
  await root.getByRole('button',{name:'Settings'}).click();
  await root.getByRole('combobox',{name:'Chapter'}).selectOption('6');
  await expect.poll(()=>root.locator(':scope > video').evaluate(el=>el.currentTime)).toBeCloseTo(6,1);
  await page.evaluate(()=>window.chapterTest.view.setMetadata({title:'No chapters'}));
  await expect(root.locator('.vp-markers span')).toHaveCount(0);
  await expect(root.getByRole('combobox',{name:'Chapter'})).toBeHidden();
  await page.evaluate(()=>{window.chapterTest.view.destroy();window.chapterTest.player.destroy();});
});

test('WebVTT sprites crop the correct image region without starting another video request',async({page})=>{
  await page.route('https://images.example/sprite.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="90"><rect width="160" height="90" fill="red"/><rect x="160" width="160" height="90" fill="blue"/></svg>'}));
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {mountVideoView}=await import('/src/view.js');
    const {parseVideoThumbnails}=await import('/src/thumbnails.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='sprite-test';video.src=document.querySelector('#media').src;root.append(video);document.querySelector('.demo').append(root);
    const player=createVideoPlayer(createNativeProvider(video));
    const thumbnails=parseVideoThumbnails('WEBVTT\n\n00:00.000 --> 00:06.000\nsprite.svg#xywh=0,0,160,90\n\n00:06.000 --> 00:12.000\nsprite.svg#xywh=160,0,160,90',{baseURL:'https://images.example/index.vtt'});
    const view=mountVideoView(root,player,{video,thumbnails,previewSource:video.src});
    window.spriteTest={view,player};
  });
  const root=page.locator('#sprite-test'),seek=root.getByRole('slider',{name:'Seek'});
  await expect(seek).toBeEnabled();
  const box=await seek.boundingBox();
  await seek.hover({position:{x:box.width*.75,y:box.height/2}});
  await expect(root.locator('.vp-preview-image')).toBeVisible();
  await expect.poll(()=>root.locator('.vp-preview-image img').evaluate(img=>img.style.left)).toBe('-100%');
  await expect(root.locator('.vp-preview video')).toHaveCount(0);
  await seek.hover({position:{x:box.width*.25,y:box.height/2}});
  await expect.poll(()=>root.locator('.vp-preview-image img').evaluate(img=>img.style.left)).toBe('0%');
  await page.evaluate(()=>window.spriteTest.view.setMetadata({title:'No sprites'}));
  await expect(root.locator('.vp-preview-image')).toBeHidden();
  await page.evaluate(()=>{window.spriteTest.view.destroy();window.spriteTest.player.destroy();});
});

test.describe('touch gestures',()=>{
  test.use({
    hasTouch:true,
    viewport:{width:900,height:900},
    page:async({page},use)=>{
      // Install before navigation so the view and its timers share one clock.
      await page.clock.install({time:new Date(0)});
      await page.clock.pauseAt(new Date(60_000));
      await use(page);
    }
  });
  for(const order of ['drag first','drag second'])test(`a returning touch drag is not a double tap (${order})`,async({page,browserName})=>{
    const video=page.locator('#media');
    const box=await video.boundingBox(),x=Math.round(box.x+box.width*.76),y=Math.round(box.y+box.height*.5);
    // Embedding applications may own touch-action. In Chromium, prevent the
    // browser's pan cancellation so actual trusted movement reaches the view.
    await video.evaluate(el=>{el.style.touchAction='none';window.touchPath=[];
      for(const type of ['pointerdown','pointermove','pointerup','pointercancel'])el.addEventListener(type,event=>window.touchPath.push({type,trust:event.isTrusted,x:event.clientX}));});
    const session=browserName==='chromium'?await page.context().newCDPSession(page):null;
    let pointerId=0;
    const gesture=async offsets=>{
      pointerId++;
      if(session){
        const send=(type,points)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:points});
        await send('touchStart',[{x,y,id:pointerId}]);
        for(const offset of offsets)await send('touchMove',[{x:x+offset,y,id:pointerId}]);
        await send('touchEnd',[]);
      }else{
        // Other engines have no exposed native touch-drag automation API.
        await video.evaluate((el,{x,y,offsets,pointerId})=>{
          const send=(type,clientX)=>el.dispatchEvent(new PointerEvent(type,{pointerType:'touch',isPrimary:true,pointerId,bubbles:true,clientX,clientY:y}));
          send('pointerdown',x);for(const offset of offsets)send('pointermove',x+offset);send('pointerup',x);
        },{x,y,offsets,pointerId});
      }
    };
    try{
      const tap=()=>gesture([]),drag=()=>gesture([-65,0]);
      await (order==='drag first'?drag():tap());await page.clock.runFor(100);await (order==='drag first'?tap():drag());
      await page.clock.runFor(100);
      const events=await page.evaluate(()=>window.touchPath);
      expect(events.filter(event=>event.type==='pointerdown')).toHaveLength(2);
      expect(events.filter(event=>event.type==='pointerup')).toHaveLength(2);
      expect(events.some(event=>event.type==='pointermove'&&Math.abs(event.x-x)>18)).toBe(true);
      expect(events.some(event=>event.type==='pointercancel')).toBe(false);
      if(session)expect(events.every(event=>event.trust)).toBe(true);
      await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBe(0);
      await expect(page.locator('.vp-gesture')).toBeHidden();
      // A sub-threshold motion remains a tap, and normal double tap can seek.
      await page.clock.runFor(500);await gesture([-5,0]);await page.clock.runFor(100);await tap();
      await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(10,0);
      await expect.poll(()=>video.evaluate(el=>el.paused)).toBe(true);
      await expect(page.locator('.vp-gesture')).toHaveText('+10 s');
    }finally{await session?.detach();await page.clock.resume()}
  });
  test('single tap reveals controls, double tap seeks without toggling playback',async({page})=>{
    const video=page.locator('#media');
    const box=await video.boundingBox();
    const tap=async(fraction)=>page.touchscreen.tap(box.x+box.width*fraction,box.y+box.height*.5);
    await tap(.75);
    await expect.poll(()=>video.evaluate(el=>el.paused)).toBe(true);
    // Exercise both sides of the double-tap window independently of driver latency.
    await page.clock.runFor(500);
    await tap(.75);
    await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBe(0);
    await page.clock.runFor(100);
    await tap(.75);
    await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(10,0);
    await expect.poll(()=>video.evaluate(el=>el.paused)).toBe(true);
    await expect(page.locator('.vp-gesture')).toHaveText('+10 s');
    await tap(.25);await page.clock.runFor(100);await tap(.25);
    await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(0,0);
    await expect.poll(()=>video.evaluate(el=>el.paused)).toBe(true);
    await tap(.5);await page.clock.runFor(100);await tap(.5);
    await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(0,0);
    await page.clock.resume();
    await page.getByRole('button',{name:'Play',exact:true}).click();
    await expect.poll(()=>video.evaluate(el=>el.paused)).toBe(false);
  });
});

test('native concurrent HTTP video and WebVTT expose positive duration without the library',async({page})=>{
  // A standalone document, with no imported player, view or chapter adapter.
  await page.goto('/browser/streaming.html');
  await page.evaluate(()=>{
    const first=document.querySelector('#media');
    first.preload='auto';first.src='/test-media/sintel/trailer.mp4';
  });
  const primary=page.locator('#media');
  await expect.poll(()=>primary.evaluate(video=>video.duration),{timeout:10000}).toBeGreaterThan(6);
  await page.evaluate(()=>{
    const first=document.querySelector('#media'),video=document.createElement('video');
    video.id='native-concurrent-media';video.src=first.src;
    const track=document.createElement('track');
    track.kind='chapters';track.srclang='en';track.src='/.test-media/native-chapters.vtt';
    video.append(track);document.body.append(video);track.track.mode='hidden';
  });
  const second=page.locator('#native-concurrent-media');
  try{
    await expect.poll(()=>second.evaluate(video=>video.duration),{timeout:15000}).toBeGreaterThan(6);
    await expect.poll(()=>second.evaluate(video=>video.querySelector('track').readyState)).toBe(2);
    expect(await second.evaluate(video=>Array.from(video.textTracks[0].cues??[],cue=>({start:cue.startTime,end:cue.endTime,text:cue.text})))).toEqual([
      {start:0,end:6,text:'Opening'},{start:6,end:12,text:'Finale'}
    ]);
    await expect.poll(()=>primary.evaluate(video=>video.duration)).toBeGreaterThan(6);
  }catch(error){
    const evidence=await page.evaluate(()=>Array.from(document.querySelectorAll('video'),video=>({
      id:video.id,duration:String(video.duration),readyState:video.readyState,networkState:video.networkState,
      error:video.error?.code??null,trackReady:video.querySelector('track')?.readyState??null,
      cues:Array.from(video.textTracks[0]?.cues??[],cue=>cue.text)
    }))).catch(()=>null);
    console.log('Concurrent native chapter baseline evidence',JSON.stringify(evidence));throw error;
  }finally{
    await page.evaluate(()=>{
      for(const video of document.querySelectorAll('video')){
        video.pause();video.removeAttribute('src');video.load();
      }
      document.querySelector('#native-concurrent-media')?.remove();
    });
  }
});

function observeChapterNetwork(page){
  const events=[],ids=new WeakMap();
  let nextId=0;
  const relevant=request=>/^\/(?:test-media\/(?:sintel|bunny)\/trailer\.mp4|\.test-media\/native-chapters\.vtt)$/.test(new URL(request.url()).pathname);
  function record(request,details){
    if(!relevant(request))return;
    if(!ids.has(request))ids.set(request,++nextId);
    events.push({id:ids.get(request),url:request.url(),...details});
  }
  const onRequest=request=>record(request,{event:'request',method:request.method(),range:request.headers()['range']??null});
  const onResponse=response=>{
    const headers=response.headers();
    record(response.request(),{event:'response',status:response.status(),contentRange:headers['content-range']??null,contentLength:headers['content-length']??null});
  };
  const onFinished=request=>record(request,{event:'finished',timing:request.timing()});
  const onFailed=request=>record(request,{event:'failed',error:request.failure()?.errorText??null});
  page.on('request',onRequest);page.on('response',onResponse);
  page.on('requestfinished',onFinished);page.on('requestfailed',onFailed);
  return {events,stop(){
    page.off('request',onRequest);page.off('response',onResponse);
    page.off('requestfinished',onFinished);page.off('requestfailed',onFailed);
  }};
}

for(const distinctURL of [false,true])test('native WebVTT chapter track loads automatically and explicit metadata overrides it'+(distinctURL?' with a distinct URL serving identical media bytes':''),async({page})=>{
  const network=observeChapterNetwork(page);
  try{
    await page.evaluate(async distinctURL=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {createNativeProvider}=await import('/src/native.js');
      const {mountVideoView}=await import('/src/view.js');
      const root=document.createElement('div'),video=document.createElement('video');root.id='native-chapters-test';
      const track=document.createElement('track'),observations=[];
      const record=event=>observations.push({event:event.type,duration:String(video.duration),readyState:video.readyState,
        networkState:video.networkState,trackReady:track.readyState});
      for(const name of ['loadstart','emptied','durationchange','loadedmetadata','loadeddata','canplay','error','suspend'])video.addEventListener(name,record);
      for(const name of ['load','error'])track.addEventListener(name,record);
      const source=document.querySelector('#media').src;
      // The test HTTP server resolves the pathname, so a distinct query
      // identifies the same fixture bytes without sharing the exact URL.
      const distinct=new URL(source);
      distinct.searchParams.set('chapter-comparison','distinct');
      video.src=distinctURL?distinct.href:source;
      track.kind='chapters';track.srclang='en';track.src='/.test-media/native-chapters.vtt';
      video.append(track);root.append(video);document.querySelector('.demo').append(root);
      const player=createVideoPlayer(createNativeProvider(video));
      const view=mountVideoView(root,player,{video,chapterLanguage:'en'});
      window.nativeChapterTest={view,player,track,video,root,observations};
    },distinctURL);
    const root=page.locator('#native-chapters-test');
    // Keep the actual HTTP media and native WebVTT fetch separate from
    // assertions about the library's chapter rendering.
    await expect.poll(()=>page.evaluate(()=>window.nativeChapterTest.video.duration),{timeout:15000}).toBeGreaterThan(6);
    await expect.poll(()=>page.evaluate(()=>window.nativeChapterTest.track.readyState),{timeout:15000}).toBe(2);
    await expect.poll(()=>page.evaluate(()=>Array.from(window.nativeChapterTest.track.track.cues??[],cue=>({start:cue.startTime,end:cue.endTime,text:cue.text})))).toEqual([
      {start:0,end:6,text:'Opening'},{start:6,end:12,text:'Finale'}
    ]);
    await expect(root.locator('.vp-markers span')).toHaveCount(1,{timeout:15000});
    await root.getByRole('button',{name:'Settings'}).click();
    await expect(root.getByRole('combobox',{name:'Chapter'}).locator('option')).toHaveText(['Choose chapter','0:00 · Opening','0:06 · Finale']);
    await page.evaluate(()=>window.nativeChapterTest.view.setMetadata({chapters:[]}));
    await expect(root.locator('.vp-markers span')).toHaveCount(0);
    expect(await page.evaluate(()=>window.nativeChapterTest.track.track.mode)).toBe('disabled');
  }catch(error){
    const evidence=await page.evaluate(()=>{
      const {video,track,root,observations}=window.nativeChapterTest;
      return {observations,src:video.currentSrc,
        seekable:Array.from({length:video.seekable.length},(_,i)=>[video.seekable.start(i),video.seekable.end(i)]),
        duration:String(video.duration),videoReady:video.readyState,networkState:video.networkState,
        mediaError:video.error?.code??null,trackReady:track.readyState,mode:track.track.mode,
        cues:Array.from(track.track.cues??[],cue=>({start:cue.startTime,end:cue.endTime,text:cue.text})),
        markers:root.querySelectorAll('.vp-markers span').length,seekDisabled:root.querySelector('[data-vp=seek]')?.disabled??null};
    }).catch(()=>null);
    console.log('Native chapter evidence',JSON.stringify(evidence));
    console.log('Native chapter HTTP evidence',JSON.stringify({distinctURL,events:network.events}));
    throw error;
  }finally{
    network.stop();
    await page.evaluate(()=>{
      const fixture=window.nativeChapterTest;
      if(!fixture)return;
      const {view,player,video,root}=fixture;
      try{view.destroy()}finally{
        try{player.destroy()}finally{video.pause();video.removeAttribute('src');video.load();root.remove()}
      }
    });
  }
});

test('source switch discards late state and menu responses from previous media',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.append(video);document.body.append(root);
    let resolveOld,oldRead=true,revision=0,resolveMenu;
    const oldState=new Promise(resolve=>{resolveOld=resolve});
    const oldMenu=new Promise(resolve=>{resolveMenu=resolve});
    const listeners=new Set();
    const emit=()=>{for(const listener of listeners)listener()};
    const sample=time=>({paused:true,ended:false,currentTime:time,duration:120,volume:1,muted:false,playbackRate:1});
    const provider={getState(){return oldRead?oldState:sample(revision===0?10:4)},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},loadSource(){revision++;oldRead=false;emit()},play(){},pause(){},seek(){},getQualities(){return revision===0?oldMenu:[{id:'new',label:'New quality',active:true}]},setQuality(){}};
    const p=createVideoPlayer(provider),view=mountVideoView(root,p,{video});
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    root.querySelector('[data-vp=settings]').click();
    await p.loadSource({kind:'custom',src:'next'});
    resolveOld(sample(99));resolveMenu([{id:'old',label:'Old quality',active:true}]);
    await settle();
    const time=root.querySelector('[data-vp=current]').textContent;
    const closed=root.querySelector('[data-vp=menu]').hidden;
    root.querySelector('[data-vp=settings]').click();await settle();
    const options=Array.from(root.querySelector('[data-vp=quality]').options,option=>option.textContent);
    view.destroy();p.destroy();root.remove();
    return {time,closed,options,subscriptions:listeners.size};
  });
  expect(result).toEqual({time:'0:04',closed:true,options:['New quality'],subscriptions:0});
});

test('burst events coalesce into one read per animation frame and stable time text is not rewritten',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.append(video);document.body.append(root);
    let reads=0;
    const listeners=new Set();
    const emit=()=>{for(const listener of listeners)listener()};
    const provider={getState(){reads++;return {paused:true,ended:false,currentTime:4.2,duration:120,volume:1,muted:false,playbackRate:1}},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},seek(){}};
    const p=createVideoPlayer(provider),view=mountVideoView(root,p,{video});
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    await frame();await frame();
    const baseline=reads;
    let mutations=0;
    const observer=new MutationObserver(records=>{mutations+=records.length});
    observer.observe(root.querySelector('[data-vp=current]'),{childList:true,characterData:true,subtree:true});
    for(let i=0;i<1000;i++)emit();
    await frame();await frame();
    const burstReads=reads-baseline;
    observer.disconnect();view.destroy();p.destroy();root.remove();
    return {burstReads,mutations,subscriptions:listeners.size};
  });
  expect(result).toEqual({burstReads:1,mutations:0,subscriptions:0});
});

test.afterEach(async({page},testInfo)=>{
  if(testInfo.status===testInfo.expectedStatus)return;
  const evidence=await page.locator('video').evaluateAll(elements=>elements.map(video=>({
    src:video.currentSrc,readyState:video.readyState,networkState:video.networkState,
    paused:video.paused,ended:video.ended,duration:String(video.duration),currentTime:video.currentTime,
    seekable:Array.from({length:video.seekable.length},(_,i)=>[video.seekable.start(i),video.seekable.end(i)]),
    error:video.error?{code:video.error.code,message:video.error.message}:null
  }))).catch(()=>[]);
  console.log('media failure evidence',JSON.stringify(evidence));
});

test('a permanently pending old source read cannot block rendering the new source or resurrect it after teardown',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.append(video);document.body.append(root);
    let resolveOld,revision=0,reads=0,plays=0;
    const pending=new Promise(resolve=>{resolveOld=resolve});
    const listeners=new Set();
    const emit=()=>{for(const listener of listeners)listener()};
    const sample=time=>({paused:true,ended:false,currentTime:time,duration:120,volume:1,muted:false,playbackRate:1});
    const provider={getState(){reads++;return revision===0?pending:sample(17)},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},loadSource(){revision++;emit()},play(){plays++},pause(){},seek(){}};
    const p=createVideoPlayer(provider),view=mountVideoView(root,p,{video});
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    video.click(); // An unknown initial state must not toggle playback.
    await p.loadSource({kind:'custom',src:'next'});
    await settle();
    const timeBeforeOldResolution=root.querySelector('[data-vp=current]').textContent;
    const enabled=!root.querySelector('[data-vp=seek]').disabled;
    const readsBefore=reads;
    resolveOld(sample(99));await settle();
    const timeAfterOldResolution=root.querySelector('[data-vp=current]').textContent;
    const extraReads=reads-readsBefore;
    view.destroy();p.destroy();root.remove();
    return {timeBeforeOldResolution,timeAfterOldResolution,enabled,extraReads,plays,subscriptions:listeners.size};
  });
  expect(result).toEqual({timeBeforeOldResolution:'0:17',timeAfterOldResolution:'0:17',enabled:true,extraReads:0,plays:0,subscriptions:0});
});

test('native HTTP clips expose positive metadata duration without the library',async({page})=>{
  const result=await page.evaluate(async()=>{
    const video=document.createElement('video');video.preload='metadata';video.muted=true;
    document.body.append(video);
    const durations=[];
    for(const src of ['/test-media/sintel/trailer.mp4','/test-media/bunny/trailer.mp4','/test-media/sintel/trailer.mp4']){
      const loaded=new Promise((resolve,reject)=>{
        const cleanup=()=>{video.removeEventListener('loadedmetadata',ready);video.removeEventListener('error',failed);clearTimeout(timer)};
        const ready=()=>{cleanup();resolve(video.duration)};
        const failed=()=>{cleanup();reject(Error(video.error?.message||'Media loading failed'))};
        const timer=setTimeout(()=>{cleanup();reject(Error('Native metadata timeout'))},10000);
        video.addEventListener('loadedmetadata',ready);video.addEventListener('error',failed);
      });
      video.src=src;
      durations.push(await loaded);
    }
    video.removeAttribute('src');video.load();video.remove();
    return durations;
  });
  expect(result).toHaveLength(3);
  for(const duration of result){expect(duration).toBeGreaterThan(11.9);expect(duration).toBeLessThan(12.1)}
});

test('finite live DVR uses a moving window, clamps stale scrubbing, and delegates go-live',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.append(video);document.body.append(root);
    let currentTime=115,live=true,ranges=[[100,140]],goLiveCalls=0;
    const seeks=[],listeners=new Set();
    const emit=()=>{for(const listener of listeners)listener()};
    const provider={getState:()=>({paused:true,ended:false,currentTime,duration:140,volume:1,muted:false,playbackRate:1,live}),getTimeline:()=>({buffered:[],seekable:ranges}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},seek(time){seeks.push(time);currentTime=time;emit()},goLive(){goLiveCalls++;currentTime=ranges.at(-1)[1];emit()}};
    const p=createVideoPlayer(provider),view=mountVideoView(root,p,{video});
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    await settle();
    const seek=root.querySelector('[data-vp=seek]'),button=root.querySelector('[data-vp=go-live]');
    const initial={min:Number(seek.min),max:Number(seek.max),label:button.textContent,visible:!button.hidden,enabled:!button.disabled};
    seek.value='105';seek.dispatchEvent(new Event('input'));
    ranges=[[120,160]];emit();await settle();
    seek.dispatchEvent(new Event('change'));
    await settle();
    button.click();await settle();
    const after={min:Number(seek.min),max:Number(seek.max),value:Number(seek.value),goLiveCalls,seeks};
    live=false;ranges=[[0,140]];currentTime=90;emit();await settle();
    const vod={hidden:button.hidden,min:Number(seek.min),max:Number(seek.max)};
    view.destroy();p.destroy();root.remove();
    return {initial,after,vod};
  });
  expect(result).toEqual({initial:{min:100,max:140,label:'LIVE',visible:true,enabled:true},after:{min:120,max:160,value:160,goLiveCalls:1,seeks:[120]},vod:{hidden:true,min:0,max:140}});
});

test('native provider changes progressive sources repeatedly without explicit duplicate load calls',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const video=document.createElement('video');video.preload='metadata';video.muted=true;
    document.body.append(video);
    const player=createVideoPlayer(createNativeProvider(video));
    const nativeLoad=video.load;
    let explicitLoads=0;video.load=function(){explicitLoads++;return nativeLoad.call(this)};
    const durations=[];
    try{
      for(let index=0;index<4;index++){
        const ready=new Promise((resolve,reject)=>{
          const finish=(callback,value)=>{clearTimeout(timer);video.removeEventListener('loadedmetadata',loaded);video.removeEventListener('error',failed);callback(value)};
          const loaded=()=>finish(resolve,video.duration);
          const failed=()=>finish(reject,Error(video.error?.message||'Media loading failed'));
          const timer=setTimeout(()=>finish(reject,Error('Metadata timeout')),5000);
          video.addEventListener('loadedmetadata',loaded);video.addEventListener('error',failed);
        });
        await player.loadSource({kind:'native',src:'/test-media/'+(index%2?'bunny':'sintel')+'/trailer.mp4'});
        durations.push(await ready);
      }
      return {durations,explicitLoads};
    }finally{
      player.destroy();
      video.removeAttribute('src');nativeLoad.call(video);video.remove();
    }
  });
  expect(result.explicitLoads).toBe(0);
  expect(result.durations).toHaveLength(4);
  for(const duration of result.durations){expect(duration).toBeGreaterThan(11.9);expect(duration).toBeLessThan(12.1)}
});


test('collection selector follows season and episode selection, preserves unrelated DOM and cleans subscriptions',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createVideoSeries}=await import('/src/series.js');
    const {mountCollectionSelector}=await import('/src/collection-view.js');
    const root=document.createElement('div');root.id='collection-controls';
    const marker=document.createElement('span');marker.id='unrelated-collection';root.append(marker);document.body.append(root);
    const calls=[];
    const player=createVideoPlayer({getState:()=>({paused:true}),subscribe:()=>()=>{},play(){},pause(){},loadSource(source){calls.push(source.src)}});
    const series=createVideoSeries(player,{id:'show',seasons:[
      {id:'s1',title:'Season 1',number:1,episodes:[{id:'e1',title:'Episode 1',number:1,source:{kind:'custom',src:'e1'}},{id:'e2',title:'Episode 2',number:2,source:{kind:'custom',src:'e2'}}]},
      {id:'empty',title:'Unavailable',number:2,episodes:[]},
      {id:'s3',title:'Season 3',number:3,episodes:[{id:'e3',title:'Episode 1',number:1,source:{kind:'custom',src:'e3'}}]}
    ]},{initialItemId:'e1'});
    const selected=[];
    const selector=mountCollectionSelector(root,series,{groupLabel:'Season',itemLabel:'Episode',onSelected:state=>selected.push(state.currentItem.id)});
    window.collectionTest={player,series,selector,calls,selected};
  });
  const season=page.getByLabel('Season',{exact:true}),episode=page.getByLabel('Episode',{exact:true});
  await expect(season).toHaveValue('s1');await expect(episode).toHaveValue('e1');
  await expect(season.locator('option[value="empty"]')).toBeDisabled();
  await episode.selectOption('e2');
  await expect.poll(()=>page.evaluate(()=>window.collectionTest.selected)).toEqual(['e2']);
  await season.selectOption('s3');
  await expect(episode).toHaveValue('e3');
  await expect.poll(()=>page.evaluate(()=>window.collectionTest.selected)).toEqual(['e2','e3']);
  await page.evaluate(()=>window.collectionTest.series.previousEpisode());
  await expect(season).toHaveValue('s1');await expect(episode).toHaveValue('e2');
  await page.evaluate(()=>window.collectionTest.selector.setDisabled(true));
  await expect(season).toBeDisabled();await expect(episode).toBeDisabled();
  await page.evaluate(()=>{const t=window.collectionTest;t.selector.destroy();t.series.destroy();t.player.destroy()});
  await expect(season).toHaveCount(0);await expect(page.locator('#unrelated-collection')).toHaveCount(1);
});

test('native control view routes play through an optional host command and leaves pause unchanged',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='routed-player';root.append(video);document.body.append(root);
    let paused=true,emit;
    const calls=[];
    const player=createVideoPlayer({
      getState:()=>({paused,ended:false,currentTime:0,duration:12}),
      subscribe(fn){emit=fn;return()=>{}},
      play(){calls.push('raw-play');paused=false;emit()},
      pause(){calls.push('pause');paused=true;emit()}
    });
    const view=mountVideoView(root,player,{video,onPlay:async()=>{calls.push('routed-play');await player.play()}});
    window.routedTest={player,view,calls};
  });
  const button=page.locator('#routed-player [data-vp=play]');
  await expect(button).toBeEnabled();await button.click();
  await expect.poll(()=>page.evaluate(()=>window.routedTest.calls)).toEqual(['routed-play','raw-play']);
  await expect(button).toHaveAttribute('aria-label','Pause');
  await button.click();
  await expect.poll(()=>page.evaluate(()=>window.routedTest.calls)).toEqual(['routed-play','raw-play','pause']);
  await page.evaluate(()=>{window.routedTest.view.destroy();window.routedTest.player.destroy()});
});


test('series and ads demo plays actual ad media before content, skips, and changes season',async({page},testInfo)=>{
  await page.goto('/extensions.html');
  const season=page.getByLabel('Season',{exact:true}),episode=page.getByLabel('Episode',{exact:true});
  await expect(season).toHaveValue('season-1');await expect(episode).toHaveValue('s1e1');
  const play=page.locator('#player [data-vp=play]'),ad=page.locator('#advertisement'),adVideo=page.locator('#ad-media'),content=page.locator('#media');
  await expect(play).toBeEnabled();await play.click();
  await expect(ad).toBeVisible();
  await expect(season).toBeDisabled();
  await expect.poll(()=>adVideo.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(.1);
  expect(await content.evaluate(el=>el.paused)).toBe(true);
  const skip=page.getByRole('button',{name:'Skip ad',exact:true});
  await expect(skip).toBeEnabled({timeout:10000});
  await page.evaluate(()=>{
    const button=document.querySelector('#skip-ad'),panel=document.querySelector('#advertisement'),video=document.querySelector('#ad-media');
    const events=[],controller=new AbortController();
    const sample=()=>({disabled:button.disabled,label:button.textContent,hidden:panel.hidden,
      position:video.currentTime,readyState:video.readyState,sourceMatches:video.currentSrc===video.src});
    const before=sample();
    for(const name of ['pointerdown','mousedown','pointerup','mouseup','click'])document.addEventListener(name,event=>{
      if(events.length>=32)return;
      events.push({type:event.type,target:event.target?.id||event.target?.localName||null,
        onButton:event.composedPath().includes(button),trusted:event.isTrusted,...sample()});
    },{capture:true,signal:controller.signal});
    window.adSkipEvidence=()=>{controller.abort();return {before,events,after:sample()}};
  });
  try{
    await skip.click();
    await expect(ad).toBeHidden();
  }finally{
    const evidence=await page.evaluate(()=>window.adSkipEvidence()).catch(error=>({collectionError:String(error)}));
    console.log('ad skip evidence',JSON.stringify(evidence));
    await testInfo.attach('ad-skip-evidence',{body:JSON.stringify(evidence,null,2),contentType:'application/json'});
  }
  await expect.poll(()=>content.evaluate(el=>el.paused),{timeout:10000}).toBe(false);
  await expect.poll(()=>adVideo.evaluate(el=>({paused:el.paused,src:el.getAttribute('src')}))).toEqual({paused:true,src:null});
  await expect(season).toBeEnabled();await season.selectOption('season-2');
  await expect(episode).toHaveValue('s2e1');
  await expect(page.locator('#player [data-vp=title]')).toHaveText('Sintel — reprise');
  await expect(page.locator('#demo-error')).toBeHidden();
});

test('advertising controls preserve their DOM when the observed labels and eligibility are unchanged',async({page})=>{
  await page.goto('/extensions.html');
  const result=await page.evaluate(()=>{
    const panel=document.querySelector('#advertisement'),button=document.querySelector('#skip-ad'),counter=document.querySelector('#ad-time'),video=document.querySelector('#ad-media');
    const originalHidden=panel.hidden;
    let time=0,duration=12,readyState=4,currentSrc='fixture.mp4',src='fixture.mp4';
    const getters={currentTime:()=>time,duration:()=>duration,readyState:()=>readyState,currentSrc:()=>currentSrc,src:()=>src};
    const descriptors=Object.keys(getters).map(name=>[name,Object.getOwnPropertyDescriptor(video,name)]);
    const states=[],checks=[];
    const observe=()=>video.dispatchEvent(new Event('timeupdate'));
    function exercise(){
      observe();states.push({disabled:button.disabled,label:button.textContent,counter:counter.textContent});
      const nodes=[button.firstChild,counter.firstChild];
      const observer=new MutationObserver(()=>{});
      try{
        for(const element of [button,counter])observer.observe(element,{childList:true,characterData:true,subtree:true,attributes:true});
        for(let i=0;i<50;i++)observe();
        checks.push({mutations:observer.takeRecords().length,stable:button.firstChild===nodes[0]&&counter.firstChild===nodes[1]});
      }finally{observer.disconnect()}
    }
    try{
      // Supply deterministic media observations at the native element boundary.
      // Actual demo event handlers and DOM remain in use.
      for(const [name,get] of Object.entries(getters))Object.defineProperty(video,name,{get,configurable:true});
      panel.hidden=false;
      exercise();time=1.2;exercise();time=2.2;exercise();time=3.1;exercise();
      currentSrc='obsolete.mp4';exercise();currentSrc=src;readyState=0;exercise();
      readyState=4;panel.hidden=true;exercise();duration=NaN;exercise();
    }finally{
      for(const [name,descriptor] of descriptors){if(descriptor)Object.defineProperty(video,name,descriptor);else delete video[name]}
      panel.hidden=originalHidden;observe();
    }
    return {states,checks};
  });
  expect(result.states).toEqual([
    {disabled:true,label:'Skip in 2s',counter:'· 12s'},
    {disabled:true,label:'Skip in 1s',counter:'· 11s'},
    {disabled:false,label:'Skip ad',counter:'· 10s'},
    {disabled:false,label:'Skip ad',counter:'· 9s'},
    {disabled:true,label:'Skip ad',counter:'· 9s'},
    {disabled:true,label:'Skip ad',counter:'· 9s'},
    {disabled:true,label:'Skip ad',counter:'· 9s'},
    {disabled:true,label:'Skip ad',counter:''}
  ]);
  expect(result.checks).toEqual(Array.from({length:8},()=>({mutations:0,stable:true})));
});

test('extension demonstration fits narrow mobile viewport without horizontal scrolling',async({page})=>{
  await page.setViewportSize({width:360,height:740});
  await page.goto('/extensions.html');
  await expect(page.getByLabel('Season',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Episode',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});


test('series advertising demo coordinates post-roll and next-episode pre-roll with actual media',async({page})=>{
  test.setTimeout(60000);
  await page.goto('/extensions.html');
  const ad=page.locator('#advertisement'),content=page.locator('#media');
  const play=page.locator('#player [data-vp=play]'),episode=page.getByLabel('Episode',{exact:true});
  const skip=page.getByRole('button',{name:'Skip ad',exact:true});
  async function skipBreak(){
    await expect(ad).toBeVisible({timeout:15000});
    await expect(skip).toBeEnabled({timeout:15000});
    await skip.click();
    await expect(ad).toBeHidden({timeout:15000});
  }
  await expect(play).toBeEnabled();await play.click();await skipBreak();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await content.evaluate(el=>{el.currentTime=6.5});
  await skipBreak();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await content.evaluate(el=>{el.currentTime=el.duration-.1});
  await expect(ad).toBeVisible({timeout:15000});
  await expect(episode).toHaveValue('s1e1');
  await expect(skip).toBeEnabled({timeout:15000});await skip.click();
  const next=page.getByRole('region',{name:'Next episode',exact:true});
  await expect(next).toBeVisible();
  await expect(next).toContainText('Big Buck Bunny');
  await expect(episode).toHaveValue('s1e1');
  await expect(episode).toHaveValue('s1e2',{timeout:15000});
  await expect(next).toBeHidden();
  const completed=await page.evaluate(()=>JSON.parse(localStorage.getItem('video.history.v1:'+JSON.stringify(['demo-series','s1e1']))||'null'));
  expect(completed).toMatchObject({completed:true});
  expect(completed.duration).toBeCloseTo(12,1);
  expect(completed.position).toBe(completed.duration);
  await expect(ad).toBeVisible({timeout:15000});
  await expect(skip).toBeEnabled({timeout:15000});await skip.click();
  await expect(ad).toBeHidden({timeout:15000});
  await expect.poll(()=>content.evaluate(el=>el.paused),{timeout:15000}).toBe(false);
  await expect(page.locator('#demo-error')).toBeHidden();
});


test('series demo exposes a user-controlled intro skip without starting playback',async({page})=>{
  await page.goto('/extensions.html');
  const content=page.locator('#media');
  const intro=page.getByRole('button',{name:'Skip intro',exact:true});
  await expect(intro).toBeVisible({timeout:15000});
  await intro.click();
  await expect.poll(()=>content.evaluate(el=>el.currentTime)).toBeCloseTo(3,0);
  await expect(intro).toBeHidden();
  expect(await content.evaluate(el=>el.paused)).toBe(true);
  await expect(page.locator('#demo-error')).toBeHidden();
});

test('continue watching selects the saved episode, restores its time and routes playback through pre-roll',async({page})=>{
  test.setTimeout(60000);
  await page.addInitScript(()=>{
    if(location.pathname.endsWith('/extensions.html'))localStorage.setItem('video.history.v1:'+JSON.stringify(['demo-series','s1e2']),JSON.stringify({position:4,duration:12,completed:false,updatedAt:100}));
  });
  await page.goto('/extensions.html');
  const continueButton=page.getByRole('button',{name:'Continue watching'});
  const episode=page.getByLabel('Episode',{exact:true}),content=page.locator('#media'),ad=page.locator('#advertisement');
  await expect(continueButton).toBeEnabled();await continueButton.click();
  await expect(episode).toHaveValue('s1e2');
  await expect(ad).toBeVisible({timeout:15000});
  expect(await content.evaluate(el=>el.paused)).toBe(true);
  await expect.poll(()=>content.evaluate(el=>el.currentTime)).toBeCloseTo(4,0);
  const skip=page.getByRole('button',{name:'Skip ad',exact:true});
  await expect(skip).toBeEnabled({timeout:15000});await skip.click();
  await expect(ad).toBeHidden();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await expect(page.locator('#episode-progress')).toContainText('Saved at');
  await expect(page.locator('#demo-error')).toBeHidden();
});


test('episode countdown can be cancelled, replayed and explicitly advanced without skipping post-roll',async({page})=>{
  test.setTimeout(60000);
  await page.goto('/extensions.html');
  const content=page.locator('#media'),episode=page.getByLabel('Episode',{exact:true});
  const ad=page.locator('#advertisement'),skip=page.getByRole('button',{name:'Skip ad',exact:true});
  const next=page.getByRole('region',{name:'Next episode',exact:true});
  const play=page.locator('#player [data-vp=play]');
  async function skipAd(){
    await expect(ad).toBeVisible({timeout:15000});
    await expect(next).toBeHidden();
    await expect(skip).toBeEnabled({timeout:15000});await skip.click();
    await expect(ad).toBeHidden({timeout:15000});
  }
  await expect(play).toBeEnabled();await play.click();await skipAd();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await content.evaluate(el=>{el.currentTime=6.5});await skipAd();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await content.evaluate(el=>{el.currentTime=el.duration-.1});await skipAd();
  await expect(next).toBeVisible();
  await expect(next).toContainText('Big Buck Bunny');
  await next.getByRole('button',{name:'Cancel',exact:true}).click();
  await expect(next).toBeHidden();
  await expect(episode).toHaveValue('s1e1');
  // No second ad break is introduced merely by replaying the same revision.
  await expect(play).toBeEnabled();await play.click();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await expect.poll(()=>content.evaluate(el=>el.currentTime)).toBeLessThan(5);
  await content.evaluate(el=>{el.currentTime=el.duration-.1});
  await expect(next).toBeVisible({timeout:15000});
  await next.getByRole('button',{name:'Play next',exact:true}).click();
  await expect(episode).toHaveValue('s1e2',{timeout:15000});
  await skipAd();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await expect(page.locator('#demo-error')).toBeHidden();
});


test('view reports only acknowledged user preference changes, including keyboard mute',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='preferences-test';root.append(video);document.body.append(root);
    let muted=false,fail=true,emit;
    const fields=[];
    const player=createVideoPlayer({
      getState:()=>({paused:true,ended:false,currentTime:0,duration:12,muted,volume:1,playbackRate:1}),
      subscribe(fn){emit=fn;return()=>{}},play(){},pause(){},
      setMuted(value){if(fail)throw Error('Mute rejected');muted=value;emit()}
    });
    const view=mountVideoView(root,player,{video,onPreferenceChanged:field=>fields.push(field)});
    window.preferenceTest={player,view,fields,enable(){fail=false}};
  });
  const root=page.locator('#preferences-test'),mute=root.getByRole('button',{name:'Mute',exact:true});
  await expect(mute).toBeEnabled();await mute.click();
  await expect(root.locator('[data-vp=status]')).toHaveText('Mute rejected');
  expect(await page.evaluate(()=>window.preferenceTest.fields)).toEqual([]);
  await page.evaluate(()=>window.preferenceTest.enable());
  await mute.click();
  await expect.poll(()=>page.evaluate(()=>window.preferenceTest.fields)).toEqual(['muted']);
  await expect(root.getByRole('button',{name:'Unmute',exact:true})).toBeVisible();
  await root.focus();await page.keyboard.press('m');
  await expect.poll(()=>page.evaluate(()=>window.preferenceTest.fields)).toEqual(['muted','muted']);
  await page.evaluate(()=>{window.preferenceTest.view.destroy();window.preferenceTest.player.destroy()});
});

test('series demo captures viewer speed and restores it before the next playback session',async({page})=>{
  test.setTimeout(60000);
  await page.goto('/extensions.html');
  const content=page.locator('#media'),root=page.locator('#player');
  await root.getByRole('button',{name:'Settings'}).click();
  await root.getByRole('combobox',{name:'Playback speed'}).selectOption('1.5');
  await expect.poll(()=>content.evaluate(el=>el.playbackRate)).toBe(1.5);
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('video.preferences.v1:'+JSON.stringify('demo-viewer'))||'null')?.playbackRate)).toBe(1.5);
  await page.reload();
  const play=root.locator('[data-vp=play]'),ad=page.locator('#advertisement');
  await expect(play).toBeEnabled();await play.click();
  await expect(ad).toBeVisible({timeout:15000});
  expect(await content.evaluate(el=>el.paused)).toBe(true);
  await expect.poll(()=>content.evaluate(el=>el.playbackRate)).toBe(1.5);
  const skip=page.getByRole('button',{name:'Skip ad',exact:true});
  await expect(skip).toBeEnabled({timeout:15000});await skip.click();
  await expect(ad).toBeHidden();await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await expect(page.locator('#demo-error')).toBeHidden();
});


test('system media action callbacks in the series demo respect pre-roll and navigate through the ad-aware start',async({page})=>{
  test.setTimeout(60000);
  // Deterministic system API boundary: Playwright cannot press an OS headset key.
  await page.addInitScript(()=>{
    const handlers=new Map();
    const session={
      metadata:null,playbackState:'none',position:null,
      setActionHandler(action,handler){if(handler===null)handlers.delete(action);else handlers.set(action,handler)},
      setPositionState(value){this.position=value??null}
    };
    Object.defineProperty(navigator,'mediaSession',{configurable:true,value:session});
    Object.defineProperty(window,'MediaMetadata',{configurable:true,value:class{constructor(input){Object.assign(this,input)}}});
    window.systemTest={session,dispatch(action,details={}){handlers.get(action)?.(details)}};
  });
  await page.goto('/extensions.html');
  const content=page.locator('#media'),ad=page.locator('#advertisement'),episode=page.getByLabel('Episode',{exact:true});
  await expect.poll(()=>page.evaluate(()=>window.systemTest.session.metadata?.title)).toBe('Sintel');
  await page.evaluate(()=>window.systemTest.dispatch('play'));
  await expect(ad).toBeVisible({timeout:15000});
  expect(await content.evaluate(el=>el.paused)).toBe(true);
  await page.evaluate(()=>{
    window.systemTest.dispatch('nexttrack');
    window.systemTest.dispatch('seekto',{seekTime:7});
  });
  await expect(episode).toHaveValue('s1e1');
  expect(await content.evaluate(el=>el.currentTime)).toBeLessThan(1);
  const skip=page.getByRole('button',{name:'Skip ad',exact:true});
  await expect(skip).toBeEnabled({timeout:15000});
  await page.evaluate(()=>window.systemTest.dispatch('skipad'));
  await expect(ad).toBeHidden();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await expect.poll(()=>page.evaluate(()=>window.systemTest.session.playbackState)).toBe('playing');
  // Next track must load the episode and route its playback through pre-roll.
  await page.evaluate(()=>window.systemTest.dispatch('nexttrack'));
  await expect(episode).toHaveValue('s1e2');
  await expect.poll(()=>page.evaluate(()=>window.systemTest.session.metadata?.title)).toBe('Big Buck Bunny');
  await expect(ad).toBeVisible({timeout:15000});
  await expect(skip).toBeEnabled({timeout:15000});await skip.click();
  await expect(ad).toBeHidden();
  await expect.poll(()=>content.evaluate(el=>el.paused)).toBe(false);
  await expect(page.locator('#demo-error')).toBeHidden();
});


test('series diagnostics report content observations and exclude advertising',async({page})=>{
  test.setTimeout(60000);
  await page.goto('/extensions.html');
  await page.locator('#qoe-details > summary').click();
  await expect(page.locator('#qoe-resolution')).toHaveText(/^[1-9]\d* × [1-9]\d*$/,{timeout:15000});
  const play=page.locator('#player [data-vp=play]'),ad=page.locator('#advertisement');
  await expect(play).toBeEnabled();await play.click();
  await expect(ad).toBeVisible({timeout:15000});
  await expect(page.locator('#qoe-phase')).toHaveText('Advertising');
  await expect(page.locator('#qoe-resolution')).toHaveText('—');
  const playing=await page.locator('#qoe-playing').textContent();
  const skip=page.getByRole('button',{name:'Skip ad',exact:true});
  await expect(skip).toBeEnabled({timeout:15000});
  expect(await page.locator('#qoe-playing').textContent()).toBe(playing);
  await skip.click();
  await expect(ad).toBeHidden();
  await expect(page.locator('#qoe-phase')).toHaveText('playing',{timeout:15000});
  await expect.poll(async()=>parseFloat(await page.locator('#qoe-playing').textContent())).toBeGreaterThan(0);
  await expect(page.locator('#demo-error')).toBeHidden();
});


test('VMAP XML uses the real browser parser and schedules all three linear break positions',async({page})=>{
  await page.goto('/browser/streaming.html');
  const result=await page.evaluate(async()=>{
    const {createVmapPlan,createVmapImaRequestFactory}=await import('/src/ads/vmap.js');
    const xml='<v:VMAP xmlns:v="http://www.iab.net/videosuite/vmap" version="1.0.1">'+
      '<v:AdBreak timeOffset="start" breakType="linear"><v:AdSource><v:AdTagURI templateType="vast3"><![CDATA[https://ads.example/vast?a=1&b=2]]></v:AdTagURI></v:AdSource></v:AdBreak>'+
      '<v:AdBreak timeOffset="50%" breakType="linear"><v:AdSource><v:VASTAdData><VAST version="3.0"><Ad id="test"/></VAST></v:VASTAdData></v:AdSource></v:AdBreak>'+
      '<v:AdBreak timeOffset="end" breakType="linear"/></v:VMAP>';
    const plan=createVmapPlan(xml,{duration:12});
    const make=createVmapImaRequestFactory({getPlan:()=>plan,createRequest:()=>({})});
    const requests=[];
    for(const entry of plan.breaks)requests.push(await make({break:entry,sourceRevision:0,contentRevision:0,signal:new AbortController().signal}));
    let rejected=false;
    try{createVmapPlan('<v:VMAP xmlns:v="http://www.iab.net/videosuite/vmap" version="1.0"><bad>')}catch(error){rejected=error.name==='VmapFormatError'}
    return {positions:plan.schedule.map(x=>x.position),tag:requests[0].adTagUrl,inline:requests[1].adsResponse,
      post:requests[2],rejected};
  });
  expect(result.positions).toEqual(['pre',6,'post']);
  expect(result.tag).toBe('https://ads.example/vast?a=1&b=2');
  expect(result.inline).toContain('<VAST version="3.0">');
  expect(result.inline).toContain('id="test"');
  expect(result.post).toBeNull();expect(result.rejected).toBe(true);
});
