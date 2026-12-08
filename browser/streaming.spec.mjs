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
