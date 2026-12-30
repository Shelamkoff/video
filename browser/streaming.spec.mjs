import {test,expect} from '@playwright/test';

test.beforeEach(async({page})=>{
  await page.goto('/browser/streaming.html');
});

async function checkPlayback(page, {hls=false}={}) {
  const video=page.locator('#media');
  await expect.poll(()=>video.evaluate(el=>el.readyState),{timeout:20000}).toBeGreaterThanOrEqual(2);
  await page.evaluate(async()=>{await window.session.player.play()});
  await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(.1);
  const state=await page.evaluate(async()=>{await window.session.player.pause();return window.session.player.getState()});
  expect(state.paused).toBe(true);
  expect(state.duration).toBeGreaterThan(10);
  expect(state.duration).toBeLessThan(14);
  await page.evaluate(()=>window.session.player.seek(7));
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(7,1);
  await expect.poll(()=>video.evaluate(el=>el.seeking),{timeout:10000}).toBe(false);
  await expect.poll(()=>page.evaluate(async()=> (await window.session.player.getPlaybackDiagnostics()).renditionId),{timeout:10000}).not.toBeNull();
  const diagnostics=await page.evaluate(()=>window.session.player.getPlaybackDiagnostics());
  expect(diagnostics.width).toBeGreaterThan(0);
  expect(diagnostics.height).toBeGreaterThan(0);
  expect(diagnostics.bitrateBps).toBeGreaterThan(0);
  expect(diagnostics.bandwidthEstimateBps===null||diagnostics.bandwidthEstimateBps>0).toBe(true);
  const quality=await page.evaluate(()=>window.session.player.getQualities());
  expect(quality.find(item=>item.id==='auto')).toBeTruthy();
  expect(quality.some(item=>item.label.includes('270p'))).toBe(true);
  if(hls)expect(quality.some(item=>item.label.includes('180p'))).toBe(true);
  const manual=quality.find(item=>item.label.includes(hls?'180p':'270p'));
  await page.evaluate(id=>window.session.player.setQuality(id),manual.id);
  await expect.poll(()=>page.evaluate(async()=> (await window.session.player.getQualities()).find(q=>q.id==='auto').active)).toBe(false);
  await page.evaluate(()=>window.session.player.setQuality('auto'));
  await expect.poll(()=>page.evaluate(async()=> (await window.session.player.getQualities()).find(q=>q.id==='auto').active)).toBe(true);
  await page.evaluate(async()=>{await window.session.destroy();await window.session.destroy()});
  const destroyed=await page.evaluate(async()=>{try{await window.session.player.play();return false}catch{return true}});
  expect(destroyed).toBe(true);
}

test('real HLS.js initializes through a source factory and plays local fMP4 HLS',async({page})=>{
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  const supported=await page.evaluate(()=>window.Hls.isSupported());
  expect(supported).toBe(true);
  await page.evaluate(async()=>{
    const {openVideoSource,createHlsSourceFactory}=await import('/src/browser.js');
    window.session=await openVideoSource('/.test-media/hls/master.m3u8',{video:document.querySelector('#media'),factories:{hls:createHlsSourceFactory(window.Hls,{enableWorker:false})}});
  });
  await checkPlayback(page,{hls:true});
});

test('real Shaka exposes both silent DASH resolutions and lets the mounted menu switch actual decoded frames',async({page})=>{
  test.setTimeout(60000);
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createShakaProvider}=await import('/src/shaka.js');
    const {mountVideoView}=await import('/src/view.js');
    window.shaka.polyfill.installAll();
    const video=document.querySelector('#media'),root=document.createElement('div');
    root.id='silent-quality-view';root.style='width:640px;height:360px';root.append(video);document.body.replaceChildren(root);
    video.muted=true;
    const engine=new window.shaka.Player();await engine.attach(video);
    engine.configure({streaming:{bufferingGoal:2,rebufferingGoal:1}});
    const player=createVideoPlayer(createShakaProvider(video,engine));
    await player.loadSource({kind:'shaka',src:'/.test-media/dash-silent-ladder/index.mpd'});
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0,settingsRefreshInterval:250});
    const select=root.querySelector('[data-vp=quality]'),changes=[];
    select.addEventListener('change',event=>changes.push({trusted:event.isTrusted,value:select.value}));
    window.silentQuality={engine,player,view,video,changes,
      async close(){view.destroy();player.destroy();await engine.destroy();root.remove()}
    };
  });
  const root=page.locator('#silent-quality-view'),quality=root.getByRole('combobox',{name:'Quality'});
  try{
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.video.readyState),{timeout:20000}).toBeGreaterThanOrEqual(2);
    const sdk=await page.evaluate(()=>{
      const {engine}=window.silentQuality;
      return {audio:engine.getAudioTracks(),variants:engine.getVariantTracks().map(t=>[t.height,t.audioId,t.audioCodec,t.audioMimeType]).sort((a,b)=>a[0]-b[0])};
    });
    expect(sdk).toEqual({audio:[],variants:[[180,null,null,null],[270,null,null,null]]});
    await root.getByRole('button',{name:'Settings'}).click();
    await expect(quality.locator('option')).toHaveText(['Auto','180p · 0.25 Mbps','270p · 0.6 Mbps']);
    const initial=await page.evaluate(()=>window.silentQuality.video.videoHeight);
    expect([180,270]).toContain(initial);
    const target=initial===270?180:270;
    const targetIndex=target===180?1:2;
    const choices=await page.evaluate(()=>window.silentQuality.player.getQualities());
    await quality.focus();
    await quality.press(targetIndex===1?'ArrowDown':'End');
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.engine.getVariantTracks().find(t=>t.active)?.height)).toBe(target);
    await expect(quality).toHaveValue(choices[targetIndex].id);
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.engine.getConfiguration().abr.enabled)).toBe(false);
    await page.evaluate(()=>window.silentQuality.player.play());
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.video.videoHeight),{timeout:15000}).toBe(target);
    await page.evaluate(()=>window.silentQuality.player.pause());
    // Switch back using the same stable menu choices. A selected rendition
    // need not appear in the decoder until the old buffer has played out.
    await quality.press(initial===180?'ArrowUp':'ArrowDown');
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.engine.getVariantTracks().find(t=>t.active)?.height)).toBe(initial);
    await page.evaluate(async()=>{const {player}=window.silentQuality;await player.seek(8);await player.play()});
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.video.videoHeight),{timeout:15000}).toBe(initial);
    await page.evaluate(()=>window.silentQuality.player.pause());
    await quality.press('Home');
    await expect.poll(()=>page.evaluate(()=>window.silentQuality.engine.getConfiguration().abr.enabled)).toBe(true);
    await expect(quality).toHaveValue('auto');
    expect(await page.evaluate(()=>window.silentQuality.changes)).toEqual([
      {trusted:true,value:choices[targetIndex].id},{trusted:true,value:choices[initial===180?1:2].id},{trusted:true,value:'auto'}
    ]);
    const activeChoices=await page.evaluate(()=>window.silentQuality.player.getQualities());
    expect(activeChoices.map(q=>q.id)).toEqual(choices.map(q=>q.id));
    expect(activeChoices.filter(q=>q.active).map(q=>q.id)).toEqual(['auto']);
  }finally{await page.evaluate(()=>window.silentQuality.close())}
});

test('real Shaka initializes through a source factory and plays local MPEG-DASH',async({page})=>{
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(()=>window.shaka.polyfill.installAll());
  expect(await page.evaluate(()=>window.shaka.Player.isBrowserSupported())).toBe(true);
  await page.evaluate(async()=>{
    const {openVideoSource,createShakaSourceFactory}=await import('/src/browser.js');
    window.session=await openVideoSource('/.test-media/dash/index.mpd',{video:document.querySelector('#media'),factories:{shaka:createShakaSourceFactory(window.shaka.Player, engine=>{engine.configure({streaming:{bufferingGoal:6}})})}});
  });
  await checkPlayback(page);
});

test('real HLS manifest subtitle selection reports the requested engine track',async({page})=>{
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.evaluate(async()=>{
    const {openVideoSource,createHlsSourceFactory}=await import('/src/browser.js');
    window.session=await openVideoSource('/.test-media/hls/master.m3u8',{video:document.querySelector('#media'),factories:{hls:createHlsSourceFactory(window.Hls,{enableWorker:false})}});
  });
  const tracks=()=>page.evaluate(()=>window.session.player.getTextTracks());
  await expect.poll(async()=> (await tracks()).map(t=>t.language).sort(),{timeout:15000}).toEqual(['en','fr']);
  const french=(await tracks()).find(track=>track.language==='fr');
  await page.evaluate(id=>window.session.player.setTextTrack(id),french.id);
  await expect.poll(async()=> (await tracks()).find(track=>track.active)?.language).toBe('fr');
  await page.evaluate(()=>window.session.player.setTextTrack(null));
  await expect.poll(async()=> (await tracks()).some(track=>track.active)).toBe(false);
  await page.evaluate(()=>window.session.destroy());
});

test('real Shaka selects and unloads an added WebVTT subtitle through its public SDK',async({page})=>{
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(()=>window.shaka.polyfill.installAll());
  await page.evaluate(async()=>{
    const {openVideoSource,createShakaSourceFactory}=await import('/src/browser.js');
    let engine;
    window.session=await openVideoSource('/.test-media/dash/index.mpd',{video:document.querySelector('#media'),factories:{shaka:createShakaSourceFactory(window.shaka.Player, value=>{engine=value})}});
    await engine.addTextTrackAsync('/.test-media/dash/captions.vtt','en','subtitle','text/vtt',undefined,'English');
  });
  const tracks=()=>page.evaluate(()=>window.session.player.getTextTracks());
  const english=(await tracks()).find(track=>track.language==='en');
  expect(english).toBeTruthy();
  await page.evaluate(id=>window.session.player.setTextTrack(id),english.id);
  await expect.poll(async()=> (await tracks()).find(track=>track.active)?.language).toBe('en');
  await page.evaluate(()=>window.session.player.setTextTrack(null));
  await expect.poll(async()=> (await tracks()).some(track=>track.active)).toBe(false);
  await page.evaluate(()=>window.session.destroy());
});

test('real HLS live playlist exposes live state and seeks to the engine sync position',async({page})=>{
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createHlsProvider}=await import('/src/hls.js');
    const video=document.querySelector('#media');
    const engine=new window.Hls({enableWorker:false,liveSyncDurationCount:2});
    engine.attachMedia(video);
    const player=createVideoPlayer(createHlsProvider(video,engine));
    window.liveTest={engine,player};
    await player.loadSource({kind:'hls',src:'/.test-media/hls/live.m3u8'});
  });
  const video=page.locator('#media');
  await expect.poll(()=>page.evaluate(async()=> (await window.liveTest.player.getState()).live),{timeout:15000}).toBe(true);
  await expect.poll(()=>video.evaluate(el=>el.readyState),{timeout:20000}).toBeGreaterThanOrEqual(2);
  await page.evaluate(async()=>{
    const {player}=window.liveTest;
    await player.play();await player.pause();
    await player.seek(2);
  });
  await expect.poll(()=>video.evaluate(el=>el.seeking),{timeout:10000}).toBe(false);
  const target=await page.evaluate(async()=>{
    const {engine,player}=window.liveTest;
    const target=engine.liveSyncPosition;
    await player.goLive();
    return target;
  });
  expect(target).toBeGreaterThan(2);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(target,0);
  await page.evaluate(()=>{window.liveTest.player.destroy();window.liveTest.engine.destroy()});
});


test('stable session manager switches a mixed playlist across native, HLS and DASH engines',async({page})=>{
  test.setTimeout(90000);
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(async()=>{
    window.shaka.polyfill.installAll();
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {createHlsSourceFactory,createShakaSourceFactory}=await import('/src/browser.js');
    const {createVideoPlaylist}=await import('/src/playlist.js');
    const container=document.createElement('div');container.id='mixed-sources';
    const unrelated=document.createElement('span');unrelated.id='unrelated-session-node';container.append(unrelated);document.body.append(container);
    const openSource=createBrowserSessionOpener(container,{
      configureVideo(video){video.muted=true;video.width=480;video.height=270},
      createFactories(){return {hls:createHlsSourceFactory(window.Hls,{enableWorker:false}),shaka:createShakaSourceFactory(window.shaka.Player)}}
    });
    const manager=createVideoSessionManager({openSource}),player=manager.player;
    const list=createVideoPlaylist(player,[
      {id:'native',source:{kind:'native',src:'/test-media/sintel/trailer.mp4'}},
      {id:'hls',source:{kind:'hls',src:'/.test-media/hls/master.m3u8'}},
      {id:'dash',source:{kind:'shaka',src:'/.test-media/dash/index.mpd'}}
    ]);
    const evidence={installed:0,removed:0,notices:0};
    player.use({id:'mixed-test',setup({player:owner,onCleanup}){
      if(owner!==player)throw Error('unstable player identity');
      evidence.installed++;onCleanup(()=>{evidence.removed++});
      onCleanup(owner.subscribe(()=>{evidence.notices++}));
    }});
    window.mixed={manager,player,list,evidence,old:[]};
  });
  const video=page.locator('#mixed-sources .vp-session-surface > video');
  for(const [index,kind] of ['native','hls','shaka'].entries()){
    const snapshot=await page.evaluate(async()=>{
      const m=window.mixed;
      const previous=document.querySelector('#mixed-sources video');
      if(previous)m.old.push(previous);
      await m.list.next();
      return {same:m.manager.player===m.player,kind:m.manager.source.kind,revision:m.player.sourceRevision,quality:m.player.capabilities.qualities};
    });
    expect(snapshot).toEqual({same:true,kind,revision:index+1,quality:kind!=='native'});
    await expect(video).toHaveCount(1);
    await expect.poll(()=>video.evaluate(el=>el.readyState),{timeout:20000}).toBeGreaterThanOrEqual(2);
    await page.evaluate(()=>window.mixed.player.play());
    await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:15000}).toBeGreaterThan(.1);
    await page.evaluate(()=>window.mixed.player.pause());
    expect(await video.evaluate(el=>el.paused)).toBe(true);
    expect(await page.evaluate(()=>window.mixed.old.every(el=>!el.isConnected&&el.paused&&!el.hasAttribute('src')))).toBe(true);
  }
  const result=await page.evaluate(async()=>{
    const m=window.mixed;
    m.list.destroy();await m.manager.destroy();
    return {evidence:m.evidence,destroyed:m.player.destroyed,source:m.manager.source};
  });
  expect(result.evidence.installed).toBe(1);expect(result.evidence.removed).toBe(1);expect(result.evidence.notices).toBeGreaterThan(0);
  expect(result.destroyed).toBe(true);expect(result.source).toBeNull();
  await expect(video).toHaveCount(0);await expect(page.locator('#unrelated-session-node')).toHaveCount(1);
});


test('native next-item preload adopts the actual prepared media element without disturbing current playback',async({page})=>{
  test.setTimeout(60000);
  await page.evaluate(async()=>{
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const container=document.createElement('div');container.id='preload-test';document.body.append(container);
    const opener=createBrowserSessionOpener(container,{configureVideo(video){video.muted=true}});
    const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
    await manager.open('/test-media/sintel/trailer.mp4');
    const first=container.querySelector('video');
    window.preloadTest={manager,container,first};
  });
  const active=page.locator('#preload-test .vp-session-surface:not([hidden]) > video');
  await expect.poll(()=>active.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
  await page.evaluate(()=>window.preloadTest.manager.player.play());
  await expect.poll(()=>active.evaluate(el=>el.currentTime)).toBeGreaterThan(.1);
  const result=await page.evaluate(async()=>{
    const {manager,container,first}=window.preloadTest;
    const revision=manager.player.sourceRevision;
    await manager.prepare('/test-media/bunny/trailer.mp4');
    const prepared=container.querySelector('[hidden] video');
    window.preloadTest.prepared=prepared;
    return {unchanged:manager.player.sourceRevision===revision,firstPlaying:!first.paused,preload:prepared.preload,preparedPaused:prepared.paused,hidden:prepared.parentElement.hidden};
  });
  expect(result).toEqual({unchanged:true,firstPlaying:true,preload:'auto',preparedPaused:true,hidden:true});
  await expect(page.locator('#preload-test video')).toHaveCount(2);
  await page.evaluate(async()=>{await window.preloadTest.manager.open('/test-media/bunny/trailer.mp4')});
  await expect(active).toHaveCount(1);await expect(page.locator('#preload-test video')).toHaveCount(1);
  expect(await page.evaluate(()=>{const t=window.preloadTest;return t.container.querySelector('video')===t.prepared&&!t.first.isConnected&&t.first.paused})).toBe(true);
  await expect.poll(()=>active.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
  await page.evaluate(()=>window.preloadTest.manager.player.play());
  await expect.poll(()=>active.evaluate(el=>el.currentTime)).toBeGreaterThan(.1);
  await page.evaluate(()=>window.preloadTest.manager.destroy());
  await expect(page.locator('#preload-test video')).toHaveCount(0);
});


test('real native failure falls back to authorized local media and recovery restores the same content position',async({page})=>{
  test.setTimeout(60000);
  await page.evaluate(async()=>{
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {createRecoveringSessionOpener,waitForVideoReady,capturePlaybackCheckpoint,recoverVideoPlayback}=await import('/src/recovery.js');
    const {createVideoPlaylist}=await import('/src/playlist.js');
    const {createAdController}=await import('/src/ads.js');
    const container=document.createElement('div');container.id='recovery-test';document.body.append(container);
    const opener=createBrowserSessionOpener(container,{configureVideo(video){video.muted=true}});
    const attempts=[],shown=[];
    const manager=createVideoSessionManager({openSource:createRecoveringSessionOpener(opener,{
      plan:source=>[{source:{kind:'native',src:'/test-media/missing-recovery.mp4'}},{source:{kind:'native',src:'/test-media/sintel/trailer.mp4'}}],
      shouldRetry(error,ctx){attempts.push(ctx.attempt.source.src);return true},
      async verify(session,signal){await waitForVideoReady(session.player,{timeoutMs:10000,signal})}
    })});
    const player=manager.player;
    const playlist=createVideoPlaylist(player,[{id:'movie',source:{kind:'native',src:'/logical-film.mp4'}}]);
    const ads=createAdController(player,{schedule:[{id:'pre',position:'pre'}],providers:[{id:'sample',playBreak(ctx){shown.push(ctx.break.id);ctx.markStarted();return 'completed'}}]});
    player.use(ads.plugin);
    await playlist.next();
    window.recoveryTest={container,manager,player,playlist,ads,attempts,shown,capturePlaybackCheckpoint,recoverVideoPlayback};
  });
  const video=page.locator('#recovery-test video');
  await expect(video).toHaveCount(1);
  expect(await page.evaluate(()=>window.recoveryTest.manager.resolvedSource.src)).toBe('/test-media/sintel/trailer.mp4');
  await page.evaluate(async()=>{
    const t=window.recoveryTest;await t.ads.play();await t.player.seek(4);
  });
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeGreaterThanOrEqual(3.9);
  await expect.poll(()=>video.evaluate(el=>el.seeking)).toBe(false);
  const result=await page.evaluate(async()=>{
    const t=window.recoveryTest;
    const old=t.container.querySelector('video');
    const checkpoint=await t.capturePlaybackCheckpoint(t.player);
    const contentRevision=t.player.contentRevision;
    const result=await t.recoverVideoPlayback(t.player,{checkpoint,playlist:t.playlist,timeoutMs:10000,blocked:()=>t.ads.getState().busy,resume:()=>t.ads.play()});
    return {result,contentPreserved:t.player.contentRevision===contentRevision,sourceRevision:t.player.sourceRevision,
      selected:t.playlist.getState().current.id,shown:t.shown,attempts:t.attempts,oldReleased:!old.isConnected&&old.paused};
  });
  expect(result.result.status).toBe('recovered');expect(result.result.restoredPosition).toBeGreaterThanOrEqual(3.9);
  expect(result.result.resumed).toBe(true);expect(result.contentPreserved).toBe(true);expect(result.sourceRevision).toBe(2);
  expect(result.selected).toBe('movie');expect(result.shown).toEqual(['pre']);expect(result.attempts).toHaveLength(2);expect(result.oldReleased).toBe(true);
  await expect(video).toHaveCount(1);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeGreaterThanOrEqual(3.9);
  expect(await video.evaluate(el=>el.paused)).toBe(false);
  await page.evaluate(async()=>{const t=window.recoveryTest; t.playlist.destroy();await t.manager.destroy()});
  await expect(video).toHaveCount(0);
});


for(const playing of [false,true])test('real Shaka fallback preserves a '+(playing?'playing':'paused')+' recovery checkpoint',async({page})=>{
  test.setTimeout(60000);
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(async()=>{
    window.shaka.polyfill.installAll();
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {createHlsSourceFactory,createShakaSourceFactory}=await import('/src/browser.js');
    const {createRecoveringSessionOpener,waitForVideoReady,capturePlaybackCheckpoint,recoverVideoPlayback}=await import('/src/recovery.js');
    const {createVideoPlaylist}=await import('/src/playlist.js');
    const container=document.createElement('div');container.id='shaka-recovery-test';document.body.append(container);
    const opened=[],retried=[];
    const opener=createBrowserSessionOpener(container,{
      configureVideo(video){video.muted=true;video.preload='metadata'},
      createFactories(){return {hls:createHlsSourceFactory(window.Hls,{enableWorker:false}),shaka:createShakaSourceFactory(window.shaka.Player,engine=>engine.configure({streaming:{bufferingGoal:6}}))}}
    });
    let planned=0;
    const manager=createVideoSessionManager({openSource:createRecoveringSessionOpener(
      (source,signal)=>{opened.push([source.kind,container.querySelectorAll('video').length]);return opener(source,signal)},
      {
        plan:()=>++planned===1?[{source:{kind:'hls',src:'/.test-media/hls/master.m3u8'}}]:[
          {source:{kind:'native',src:'/.test-media/missing-recovery.mp4'}},
          {source:{kind:'shaka',src:'/.test-media/dash/index.mpd'}}
        ],
        shouldRetry(error,ctx){retried.push(ctx.attempt.source.kind);return true},
        verify(session,signal){return waitForVideoReady(session.player,{timeoutMs:10000,signal})}
      }
    )});
    const player=manager.player;
    const playlist=createVideoPlaylist(player,[{id:'one',source:{kind:'native',src:'/logical-film.mp4'}}]);
    await playlist.select(0);
    window.shakaRecoveryTest={container,manager,player,playlist,opened,retried,capturePlaybackCheckpoint,recoverVideoPlayback};
  });
  const video=page.locator('#shaka-recovery-test video');
  try{
    await expect.poll(()=>video.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
    await page.evaluate(async()=>{const t=window.shakaRecoveryTest;await t.player.play();await t.player.seek(4.5)});
    await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeGreaterThanOrEqual(4.4);
    await expect.poll(()=>video.evaluate(el=>el.seeking)).toBe(false);
    if(!playing)await page.evaluate(()=>window.shakaRecoveryTest.player.pause());
    const recovery=await page.evaluate(async()=>{
      const t=window.shakaRecoveryTest,old=t.container.querySelector('video');
      const checkpoint=await t.capturePlaybackCheckpoint(t.player);
      const result=await t.recoverVideoPlayback(t.player,{checkpoint,playlist:t.playlist,timeoutMs:15000});
      return {checkpoint,result,logical:t.manager.source.src,resolved:t.manager.resolvedSource.kind,
        revision:t.player.sourceRevision,contentRevision:t.player.contentRevision,
        selection:t.playlist.getState().currentSourceRevision,opened:t.opened,retried:t.retried,
        oldReleased:!old.isConnected&&old.paused};
    });
    expect(recovery.checkpoint.resume).toBe(playing);
    expect(recovery.result).toEqual({status:'recovered',restoredPosition:recovery.checkpoint.position,resumed:playing});
    expect(recovery.logical).toBe('/logical-film.mp4');
    expect(recovery.resolved).toBe('shaka');
    expect(recovery.revision).toBe(recovery.checkpoint.sourceRevision+1);
    expect(recovery.contentRevision).toBe(recovery.checkpoint.contentRevision);
    expect(recovery.selection).toBe(recovery.revision);
    expect(recovery.opened).toEqual([['hls',0],['native',0],['shaka',0]]);
    expect(recovery.retried).toEqual(['native']);expect(recovery.oldReleased).toBe(true);
    await expect(video).toHaveCount(1);
    await expect.poll(()=>video.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
    await expect.poll(()=>video.evaluate(el=>el.seeking)).toBe(false);
    expect(await video.evaluate(el=>el.paused)).toBe(!playing);
    if(playing)await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeGreaterThanOrEqual(recovery.checkpoint.position-.1);
    else expect(await video.evaluate(el=>el.currentTime)).toBeCloseTo(recovery.checkpoint.position,1);
  }finally{await page.evaluate(async()=>{const t=window.shakaRecoveryTest;t.playlist.destroy();await t.manager.destroy()})}
  await expect(video).toHaveCount(0);
});

test('real browser MediaSession receives metadata, playback state and cleanup',async({page})=>{
  await page.goto('/extensions.html');
  expect(await page.evaluate(()=>!!navigator.mediaSession&&typeof MediaMetadata==='function')).toBe(true);
  await expect.poll(()=>page.evaluate(()=>navigator.mediaSession.metadata?.title)).toBe('Sintel');
  const content=page.locator('#media');
  await expect.poll(()=>content.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(1);
  const season=page.getByLabel('Season',{exact:true});
  await season.selectOption('season-2');
  await expect.poll(()=>page.evaluate(()=>navigator.mediaSession.metadata?.title)).toBe('Sintel — reprise');
  await expect.poll(()=>page.evaluate(()=>navigator.mediaSession.playbackState)).toBe('paused');
  await page.evaluate(async()=>{
    // Exercise the real DOM implementation's ownership and cleanup independently.
    const {createVideoPlayer}=await import('/src/index.js');
    const {createVideoMediaSession}=await import('/src/media-session.js');
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:false}));
    if(navigator.mediaSession.metadata!==null)throw Error('Demo did not clear its metadata');
    const player=createVideoPlayer({getState:()=>({paused:false,ended:false,currentTime:4,duration:12,playbackRate:1}),
      subscribe:()=>()=>{},play(){},pause(){}});
    const media=createVideoMediaSession(player);
    media.setMetadata({title:'Independent'});
    const off=player.use(media.plugin);
    await player.getState();await Promise.resolve();
    window.realMediaTest={player,off};
  });
  await expect.poll(()=>page.evaluate(()=>navigator.mediaSession.metadata?.title)).toBe('Independent');
  await expect.poll(()=>page.evaluate(()=>navigator.mediaSession.playbackState)).toBe('playing');
  await page.evaluate(()=>{window.realMediaTest.off();window.realMediaTest.player.destroy()});
  expect(await page.evaluate(()=>navigator.mediaSession.metadata)).toBeNull();
  expect(await page.evaluate(()=>navigator.mediaSession.playbackState)).toBe('none');
});


test('native QoE measures observed startup progress and actual video diagnostics',async({page})=>{
  test.setTimeout(60000);
  await page.goto('/browser/streaming.html');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {createVideoQoE}=await import('/src/plugins/qoe.js');
    const video=document.querySelector('video');
    video.muted=true;
    const player=createVideoPlayer(createNativeProvider(video));
    const qoe=createVideoQoE(player,{diagnosticIntervalMs:0});
    player.use(qoe.plugin);
    await player.loadSource({kind:'native',src:'/test-media/sintel/trailer.mp4'});
    window.qoeTest={player,qoe,video};
  });
  await expect.poll(()=>page.evaluate(()=>window.qoeTest.qoe.getMetrics().diagnostics?.width??0),{timeout:15000}).toBeGreaterThan(0);
  await page.evaluate(async()=>{
    const t=window.qoeTest;
    if(!t.qoe.markPlayRequested())throw Error('Startup marker rejected');
    await t.player.play();
  });
  await expect.poll(()=>page.evaluate(()=>window.qoeTest.qoe.getMetrics().startupSeconds),{timeout:15000}).not.toBeNull();
  const metrics=await page.evaluate(()=>window.qoeTest.qoe.getMetrics());
  expect(metrics.startupSeconds).toBeGreaterThanOrEqual(0);
  expect(metrics.diagnostics.height).toBeGreaterThan(0);
  expect(metrics.diagnostics.bitrateBps).toBeNull();
  await expect.poll(()=>page.evaluate(()=>window.qoeTest.qoe.getMetrics().observedPlayingSeconds)).toBeGreaterThan(0);
  await page.evaluate(()=>window.qoeTest.player.destroy());
});


test('HLS and DASH preparation reuses real buffered engines and leaves the active media playing',async({page})=>{
  test.setTimeout(90000);
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.addScriptTag({url:'/node_modules/shaka-player/dist/shaka-player.compiled.js'});
  await page.evaluate(async()=>{
    window.shaka.polyfill.installAll();
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {createHlsSourceFactory,createShakaSourceFactory}=await import('/src/browser.js');
    const {waitForVideoReady}=await import('/src/recovery.js');
    const container=document.createElement('div');container.id='stream-preload';document.body.append(container);
    const builds=[];
    const opener=createBrowserSessionOpener(container,{
      prepareKinds:['native','hls','shaka'],
      configureVideo(video){video.muted=true;video.width=480;video.height=270},
      createFactories({source,prepared,video}){
        builds.push({kind:source.kind,prepared,video});
        return {
          hls:createHlsSourceFactory(window.Hls,{enableWorker:false,maxBufferLength:6,maxMaxBufferLength:12}),
          shaka:createShakaSourceFactory(window.shaka.Player,engine=>{engine.configure({streaming:{bufferingGoal:6}})})
        };
      },
      async verifyPrepared(session,signal){await waitForVideoReady(session.player,{timeoutMs:15000,signal})}
    });
    const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
    await manager.open('/test-media/sintel/trailer.mp4');
    window.streamingPreload={manager,container,builds,staged:null,old:null};
  });
  const active=page.locator('#stream-preload .vp-session-surface:not([hidden]) > video');
  const staged=page.locator('#stream-preload .vp-session-surface[hidden] > video');
  await expect.poll(()=>active.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
  await page.evaluate(()=>window.streamingPreload.manager.player.play());
  await expect.poll(()=>active.evaluate(el=>el.currentTime)).toBeGreaterThan(.1);
  for(const source of [
    {kind:'hls',src:'/.test-media/hls/master.m3u8'},
    {kind:'shaka',src:'/.test-media/dash/index.mpd'}
  ]){
    const result=await page.evaluate(async source=>{
      const t=window.streamingPreload;
      t.old=t.container.querySelector('.vp-session-surface:not([hidden]) video');
      const revision=t.manager.player.sourceRevision;
      const prepared=await t.manager.prepare(source);
      t.staged=t.container.querySelector('[hidden] video');
      return {prepared,sameRevision:revision===t.manager.player.sourceRevision,activePlaying:!t.old.paused,
        stagedPaused:t.staged.paused,inert:t.staged.parentElement.inert,
        kind:t.manager.preparedSource.kind,builds:t.builds.length};
    },source);
    expect(result).toMatchObject({prepared:true,sameRevision:true,activePlaying:true,stagedPaused:true,inert:true,kind:source.kind});
    await expect(staged).toHaveCount(1);
    await expect.poll(()=>staged.evaluate(el=>el.buffered.length),{timeout:20000}).toBeGreaterThan(0);
    expect(await staged.evaluate(el=>el.paused)).toBe(true);
    await page.evaluate(source=>window.streamingPreload.manager.open(source),source);
    expect(await page.evaluate(()=>{const t=window.streamingPreload;return {
      reused:t.container.querySelector('video')===t.staged,oldReleased:!t.old.isConnected&&t.old.paused,builds:t.builds.length
    }})).toEqual({reused:true,oldReleased:true,builds:result.builds});
    await expect(staged).toHaveCount(0);await expect(active).toHaveCount(1);
    await page.evaluate(()=>window.streamingPreload.manager.player.play());
    await expect.poll(()=>active.evaluate(el=>el.currentTime),{timeout:15000}).toBeGreaterThan(.1);
  }
  await page.evaluate(()=>window.streamingPreload.manager.destroy());
  await expect(page.locator('#stream-preload video')).toHaveCount(0);
});

for(const fatal of [true,false]){
  test('native browser preparation handoff '+(fatal?'falls back before activation':'adopts after a warning'),async({page})=>{
    const result=await page.evaluate(async fatal=>{
      const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
      const {createNativeProvider}=await import('/src/native.js');
      const {waitForVideoReady}=await import('/src/recovery.js');
      const container=document.createElement('div');document.body.append(container);
      const entries=[],log=[],reports=[],runtime=[];
      const failure={provider:'local-test',code:'handoff',message:'prepared handoff notification',fatal};
      const opener=createBrowserSessionOpener(container,{
        configureVideo(video){video.muted=true},
        async verifyPrepared(){
          const video=entries.at(-1).video;
          // Observe actual metadata without an extra error-channel subscription
          // so the second provider registration really is the handoff.
          if(video.readyState<1)await new Promise((resolve,reject)=>{
            video.addEventListener('loadedmetadata',resolve,{once:true});
            video.addEventListener('error',reject,{once:true});
          });
        },
        createFactories({source,surface,video,prepared}){
          const entry={source,prepared,surface,video,registrations:0,live:0};entries.push(entry);log.push('open:'+prepared);
          const native=createNativeProvider(video,{fullscreenTarget:surface});
          return {native:()=>({provider:{...native,subscribeErrors(listener){
            const off=native.subscribeErrors(listener);
            entry.live++;
            // The first subscription belongs to browser preparation; the
            // second is the manager's synchronous handoff observation.
            if(++entry.registrations===2&&prepared)listener(failure);
            return ()=>{entry.live--;off()};
          }},dispose(){log.push('close:'+prepared)}})};
        }
      });
      const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare,onError:error=>reports.push({name:error.name,cause:error.cause})});
      manager.player.subscribeErrors(error=>runtime.push(error));
      try{
        await manager.open('/.test-media/fixture.mp4');
        const revision=manager.player.sourceRevision;
        const next='/.test-media/fixture-bunny.mp4';
        await manager.prepare(next);
        const staged=entries[1];
        const ready=staged.video.readyState>=1&&staged.video.paused&&staged.surface.hidden&&staged.surface.inert;
        const unchanged=manager.player.sourceRevision===revision;
        await manager.open(next);
        await waitForVideoReady(manager.player,{timeoutMs:10000});
        const current=entries.at(-1),surfaceCount=container.children.length;
        return {ready,unchanged,source:manager.source.src,reservation:manager.preparationReserved,entries:entries.length,
          reused:current===staged,retiredHidden:staged.surface.hidden,retiredConnected:staged.surface.isConnected,
          oldReleased:!entries[0].surface.isConnected&&entries[0].video.paused,surfaceCount,
          currentReady:current.video.readyState>=1&&current.video.paused&&!current.surface.hidden&&!current.surface.inert,
          live:entries.map(e=>e.live),log:[...log],reports:[...reports],runtime:[...runtime]};
      }finally{await manager.destroy();container.remove()}
    },fatal);
    expect(result).toEqual({ready:true,unchanged:true,source:'/.test-media/fixture-bunny.mp4',reservation:false,
      entries:fatal?3:2,reused:!fatal,retiredHidden:fatal,retiredConnected:!fatal,oldReleased:true,surfaceCount:1,
      currentReady:true,live:fatal?[0,0,1]:[0,1],log:fatal?['open:false','open:true','close:false','close:true','open:false']:['open:false','open:true','close:false'],
      reports:fatal?[{name:'PreparedVideoSourceUnavailableError',cause:{provider:'local-test',code:'handoff',message:'prepared handoff notification',fatal:true}}]:[],runtime:[]});
  });
}

test('discarding a real HLS preparation preserves the current source and releases its surface',async({page})=>{
  test.setTimeout(60000);
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.evaluate(async()=>{
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {createHlsSourceFactory}=await import('/src/browser.js');
    const container=document.createElement('div');container.id='discard-preload';document.body.append(container);
    const opener=createBrowserSessionOpener(container,{
      prepareKinds:['hls'],configureVideo(video){video.muted=true},
      createFactories:()=>({hls:createHlsSourceFactory(window.Hls,{enableWorker:false})})
    });
    const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
    await manager.open('/test-media/sintel/trailer.mp4');
    window.discardTest={manager,container};
  });
  const active=page.locator('#discard-preload .vp-session-surface:not([hidden]) video');
  await expect.poll(()=>active.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
  await page.evaluate(()=>window.discardTest.manager.player.play());
  await expect.poll(()=>active.evaluate(el=>el.currentTime)).toBeGreaterThan(.1);
  const result=await page.evaluate(async()=>{
    const {manager,container}=window.discardTest;
    const original=container.querySelector('video'),revision=manager.player.sourceRevision;
    await manager.prepare('/.test-media/hls/master.m3u8');
    const prepared=container.querySelector('[hidden] video');
    await manager.clearPrepared();
    return {unchanged:manager.player.sourceRevision===revision,active:container.querySelector('video')===original,
      playing:!original.paused,released:!prepared.isConnected&&prepared.paused,prepared:manager.preparedSource};
  });
  expect(result).toEqual({unchanged:true,active:true,playing:true,released:true,prepared:null});
  await expect(page.locator('#discard-preload video')).toHaveCount(1);
  await page.evaluate(()=>window.discardTest.manager.destroy());
});


test('automatic playlist preload prepares a real HLS episode without starting it or advancing the playlist',async({page})=>{
  test.setTimeout(60000);
  await page.addScriptTag({url:'/node_modules/hls.js/dist/hls.min.js'});
  await page.evaluate(async()=>{
    const {createVideoSessionManager,createBrowserSessionOpener}=await import('/src/session.js');
    const {createHlsSourceFactory}=await import('/src/browser.js');
    const {createVideoPlaylist}=await import('/src/playlist.js');
    const {createPlaylistPreload}=await import('/src/plugins/preload.js');
    const {waitForVideoReady}=await import('/src/recovery.js');
    const container=document.createElement('div');container.id='automatic-stream-preload';document.body.append(container);
    const opener=createBrowserSessionOpener(container,{
      prepareKinds:['hls'],configureVideo(video){video.muted=true},
      createFactories:()=>({hls:createHlsSourceFactory(window.Hls,{enableWorker:false,maxBufferLength:6,maxMaxBufferLength:12})}),
      async verifyPrepared(session,signal){await waitForVideoReady(session.player,{timeoutMs:10000,signal})}
    });
    const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
    const playlist=createVideoPlaylist(manager.player,[
      {id:'first',source:{kind:'native',src:'/test-media/sintel/trailer.mp4'}},
      {id:'next',source:{kind:'hls',src:'/.test-media/hls/master.m3u8'}}
    ]);
    const preload=createPlaylistPreload(manager,playlist,{leadSeconds:15,shouldPrepare:({next})=>next.source.kind==='hls'});
    manager.player.use(preload.plugin);
    await playlist.next();
    window.autoStreamPreload={manager,playlist,preload,container};
  });
  const active=page.locator('#automatic-stream-preload .vp-session-surface:not([hidden]) video');
  const prepared=page.locator('#automatic-stream-preload .vp-session-surface[hidden] video');
  await expect.poll(()=>active.evaluate(el=>el.readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
  await expect(prepared).toHaveCount(0);
  await page.evaluate(()=>window.autoStreamPreload.manager.player.play());
  await expect.poll(()=>page.evaluate(()=>window.autoStreamPreload.preload.getState().phase),{timeout:15000}).toBe('prepared');
  await expect.poll(()=>prepared.evaluate(el=>el.buffered.length),{timeout:15000}).toBeGreaterThan(0);
  expect(await prepared.evaluate(el=>el.paused)).toBe(true);
  const transition=await page.evaluate(async()=>{
    const t=window.autoStreamPreload,old=t.container.querySelector('.vp-session-surface:not([hidden]) video');
    const staged=t.container.querySelector('[hidden] video');
    const selected=t.playlist.getState().current.id;
    const revision=t.manager.player.sourceRevision;
    await t.playlist.next();
    return {selected,oldRevision:revision,newRevision:t.manager.player.sourceRevision,
      reused:t.container.querySelector('video')===staged,oldReleased:!old.isConnected&&old.paused};
  });
  expect(transition).toEqual({selected:'first',oldRevision:1,newRevision:2,reused:true,oldReleased:true});
  await expect(prepared).toHaveCount(0);
  expect(await active.evaluate(el=>el.paused)).toBe(true);
  await page.evaluate(()=>window.autoStreamPreload.manager.player.play());
  await expect.poll(()=>active.evaluate(el=>el.currentTime),{timeout:15000}).toBeGreaterThan(.1);
  await page.evaluate(async()=>{const t=window.autoStreamPreload;t.playlist.destroy();await t.manager.destroy()});
  await expect(active).toHaveCount(0);
});


test('stitched VOD observer projects real native media progress into content and ad coordinates',async({page})=>{
  test.setTimeout(30000);
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {createStitchedTimeline,createStitchedAdObserver}=await import('/src/ads/ssai.js');
    const video=document.querySelector('#media');
    const player=createVideoPlayer(createNativeProvider(video));
    await player.loadSource({kind:'native',src:'/test-media/sintel/trailer.mp4'});
    window.stitchedTest={video,player,createStitchedTimeline,createStitchedAdObserver};
  });
  const video=page.locator('#media');
  await expect.poll(()=>video.evaluate(el=>el.duration),{timeout:10000}).toBeGreaterThan(10);
  await page.evaluate(()=>{
    const t=window.stitchedTest;
    // Local fixture with synthetic authoritative intervals; no external SSAI service.
    const timeline=t.createStitchedTimeline(t.video.duration,[{id:'preroll',start:0,end:2},{id:'midroll',start:5,end:7}]);
    t.observer=t.createStitchedAdObserver(t.player,timeline);
    t.player.use(t.observer.plugin);
  });
  await expect.poll(()=>page.evaluate(()=>window.stitchedTest.observer.getState().phase)).toBe('ad');
  await page.evaluate(()=>window.stitchedTest.player.play());
  await expect.poll(()=>page.evaluate(()=>window.stitchedTest.observer.getState().phase),{timeout:10000}).toBe('content');
  await expect.poll(()=>page.evaluate(()=>window.stitchedTest.observer.getState().break?.id),{timeout:10000}).toBe('midroll');
  const ad=await page.evaluate(()=>window.stitchedTest.observer.getState());
  expect(ad.contentTime).toBe(3);
  expect(ad.adRemaining).toBeGreaterThan(0);
  await expect.poll(()=>page.evaluate(()=>window.stitchedTest.observer.getState().phase),{timeout:10000}).toBe('content');
  await page.evaluate(()=>window.stitchedTest.player.destroy());
  expect(await page.evaluate(()=>window.stitchedTest.observer.getState().phase)).toBe('unknown');
});


test('stitched content history, chapters, resume and segment navigation use content coordinates with real native media',async({page})=>{
  test.setTimeout(45000);
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createNativeProvider}=await import('/src/native.js');
    const {createVideoPlaylist}=await import('/src/playlist.js');
    const {createVideoHistory}=await import('/src/history.js');
    const {createVideoResume}=await import('/src/resume.js');
    const {createVideoChapters,createChapterNavigation}=await import('/src/chapters.js');
    const {createVideoSegments,createSegmentSkip}=await import('/src/segments.js');
    const {createStitchedTimeline,createStitchedContentCoordinates}=await import('/src/ads/ssai.js');
    const video=document.querySelector('#media');
    const player=createVideoPlayer(createNativeProvider(video));
    await player.loadSource({kind:'native',src:'/test-media/sintel/trailer.mp4'});
    window.mappedTest={player,video,init(){
      // The fixture uses synthetic ad intervals, not a monetized service.
      const timeline=createStitchedTimeline(video.duration,[{id:'pre',start:0,end:2},{id:'mid',start:5,end:7},{id:'post',start:10,end:video.duration}]);
      const mapping=createStitchedContentCoordinates(player,timeline);
      const coordinates=revision=>revision===mapping.sourceRevision?mapping:null;
      const playlist=createVideoPlaylist(player,[{id:'movie',source:{kind:'native',src:'/test-media/sintel/trailer.mp4'}}],{initialIndex:0});
      const values=new Map(),storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
      const history=createVideoHistory(player,playlist,{key:'content',storage,coordinates});
      const resume=createVideoResume(player,{key:'content',storage,minPosition:.1,endThreshold:0,coordinates});
      const skip=createSegmentSkip(player,createVideoSegments([{id:'intro',kind:'intro',start:0,end:2}]),{coordinates});
      const chapters=createChapterNavigation(player,createVideoChapters([{start:0,title:'Opening'},{start:2,title:'Scene 1'},{start:3.5,title:'Scene 2'},{start:4,title:'Scene 3'}]),{coordinates});
      player.use(history.plugin);
      Object.assign(window.mappedTest,{timeline,playlist,history,resume,skip,chapters});
    }};
  });
  const video=page.locator('#media');
  await expect.poll(()=>video.evaluate(el=>el.duration),{timeout:10000}).toBeGreaterThan(11);
  await expect.poll(()=>video.evaluate(el=>el.seekable.length),{timeout:10000}).toBeGreaterThan(0);
  await page.evaluate(()=>window.mappedTest.init());
  expect(await page.evaluate(()=>window.mappedTest.history.save())).toBeNull();
  expect(await page.evaluate(()=>window.mappedTest.chapters.getCurrent())).toBeNull();
  await page.evaluate(()=>window.mappedTest.player.play());
  await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(2.2);
  await page.evaluate(()=>window.mappedTest.player.pause());
  const first=await page.evaluate(async()=>{
    const t=window.mappedTest,record=await t.history.save();
    return {duration:record?.duration,content:record?.position,raw:t.video.currentTime,chapter:(await t.chapters.getCurrent())?.title,candidate:(await t.skip.getCandidate())?.id};
  });
  expect(first.duration).toBe(6);expect(first.content).toBeCloseTo(first.raw-2,4);
  expect(first.chapter).toBe('Opening');expect(first.candidate).toBe('intro');
  expect(await page.evaluate(()=>window.mappedTest.skip.skip('intro'))).toBe(true);
  await expect.poll(()=>video.evaluate(el=>el.seeking)).toBe(false);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(4,1);
  expect(await page.evaluate(()=>window.mappedTest.chapters.seek(4))).toBe(false);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(4,1);
  await page.evaluate(()=>window.mappedTest.player.play());
  await expect.poll(()=>video.evaluate(el=>el.currentTime),{timeout:10000}).toBeGreaterThan(7.2);
  await page.evaluate(()=>window.mappedTest.player.pause());
  expect(await page.evaluate(()=>window.mappedTest.chapters.seek(4))).toBe(true);
  await expect.poll(()=>video.evaluate(el=>el.seeking)).toBe(false);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(8,1);
  expect(await page.evaluate(()=>window.mappedTest.resume.save())).toBeCloseTo(4,1);
  expect(await page.evaluate(()=>window.mappedTest.chapters.seek(3.5))).toBe(true);
  await expect.poll(()=>video.evaluate(el=>el.seeking)).toBe(false);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(7.5,1);
  expect(await page.evaluate(()=>window.mappedTest.resume.restore())).toBeCloseTo(4,1);
  await expect.poll(()=>video.evaluate(el=>el.currentTime)).toBeCloseTo(8,1);
  await page.evaluate(()=>{const t=window.mappedTest;t.skip.destroy();t.chapters.destroy();t.playlist.destroy();t.player.destroy()});
});
