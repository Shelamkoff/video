
import {test,expect} from './view-coverage-fixture.mjs';

test.beforeEach(async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.addStyleTag({url:'/src/styles.css'});
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    document.body.replaceChildren();
    const outside=document.createElement('button');outside.id='outside';outside.textContent='Outside';document.body.append(outside);
    const instances=[];
    for(let i=0;i<2;i++){
      const root=document.createElement('div'),video=document.createElement('video');root.id='accessible-'+i;root.style.width='640px';
      video.controls=true;root.append(video);document.body.append(root);
      let state={currentTime:20,duration:120,paused:true,ended:false,volume:.7,muted:false,playbackRate:1};
      const listeners=new Set();
      let resolveQualities,qualityPending=false,selected='auto',plays=0;
      const emit=()=>{for(const listener of listeners)listener()};
      const values=()=>[{id:'auto',label:'Auto',active:selected==='auto'},{id:'high',label:'High',active:selected==='high'}];
      const provider={getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){plays++;state={...state,paused:false};emit()},pause(){state={...state,paused:true};emit()},seek(t){state={...state,currentTime:t};emit()},setVolume(v){state={...state,volume:v};emit()},setMuted(v){state={...state,muted:v};emit()},setPlaybackRate(v){state={...state,playbackRate:v};emit()},getQualities(){return qualityPending?new Promise(r=>{resolveQualities=r}):values()},setQuality(id){if(id==='high')throw Error('Quality unavailable');selected=id}};
      const player=createVideoPlayer(provider);
      const view=mountVideoView(root,player,{video,title:'Movie '+i,accessibleLabel:'Player '+i,hideDelay:0});
      const custom=document.createElement('div');custom.tabIndex=0;custom.textContent='Custom control';view.slots.trailing.append(custom);
      instances.push({root,video,player,view,custom,plays:()=>plays,hold(){qualityPending=true},release(){qualityPending=false;resolveQualities?.(values())}});
    }
    window.accessibilityTest=instances;
  });
});

test('named groups, unique disclosure relationships, keyboard scope and focus restoration',async({page})=>{
  const first=page.getByRole('group',{name:'Player 0',exact:true});
  const second=page.getByRole('group',{name:'Player 1',exact:true});
  const a=first.getByRole('button',{name:'Settings'}),b=second.getByRole('button',{name:'Settings'});
  expect(await a.getAttribute('aria-controls')).not.toBe(await b.getAttribute('aria-controls'));
  await first.locator('.vp-slot').getByText('Custom control').focus();
  await page.keyboard.press('k');
  expect(await page.evaluate(()=>window.accessibilityTest[0].plays())).toBe(0);
  await first.focus();await page.keyboard.press('k');
  await expect(first.getByRole('button',{name:'Pause',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.accessibilityTest[1].plays())).toBe(0);
  await a.click();
  const group=first.getByRole('group',{name:'Playback settings'});
  await expect(group).toBeVisible();
  const select=group.getByRole('combobox',{name:'Playback speed'});
  await select.focus();await page.keyboard.press('Escape');
  await expect(a).toBeFocused();await expect(a).toHaveAttribute('aria-expanded','false');
  await a.click();await select.focus();await page.locator('#outside').focus();
  await expect(a).toHaveAttribute('aria-expanded','false');
  await page.evaluate(()=>{const f=window.accessibilityTest[0];f.view.destroy();f.player.destroy()});
  await expect(page.locator('#accessible-0')).not.toHaveAttribute('role');
  await expect(page.locator('#accessible-0')).not.toHaveAttribute('aria-keyshortcuts');
  await expect(second).toBeVisible();
});

for(const mode of ['light','nested-open','nested-closed','host-open']){
  test('trusted player shortcuts preserve consumer input in the '+mode+' tree',async({page})=>{
    await page.evaluate(async mode=>{
      const {createVideoPlayer}=await import('/src/index.js');
      const {createNativeProvider}=await import('/src/native.js');
      const {mountVideoView}=await import('/src/view.js');
      const root=document.createElement('div'),video=document.createElement('video');root.style='width:640px;height:360px;position:relative';
      root.append(video);document.body.append(root);video.muted=true;
      const player=createVideoPlayer(createNativeProvider(video));
      await player.loadSource({kind:'native',src:'/.test-media/fixture.mp4'});
      const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
      const input=document.createElement('input');input.type='text';input.style='width:100px;height:24px';
      let tree;
      if(mode==='host-open'){
        // A consumer's open shadow host projects the documented direct
        // native video and view layer, while owning its own input.
        tree=root.attachShadow({mode:'open'});tree.append(document.createElement('slot'));
        input.style.cssText+=';position:absolute;top:15px;left:15px;z-index:100';tree.append(input);
      }else if(mode.startsWith('nested-')){
        const host=document.createElement('div');view.slots.trailing.append(host);
        tree=host.attachShadow({mode:mode==='nested-open'?'open':'closed'});tree.append(input);
      }else view.slots.trailing.append(input);
      const events=[];
      root.addEventListener('keydown',e=>events.push({key:e.key,trusted:e.isTrusted,prevented:e.defaultPrevented}));
      window.shortcutScope={root,video,player,view,input,
        snap:()=>({value:input.value,paused:video.paused,time:video.currentTime,muted:video.muted,events:[...events],
          inputFocused:(tree??document).activeElement===input}),
        close(){view.destroy();player.destroy();root.remove()}
      };
    },mode);
    try{
      await expect.poll(()=>page.evaluate(()=>{const {root,video}=window.shortcutScope;return video.readyState>=2&&!root.querySelector('[data-vp=seek]').disabled}),{timeout:15000}).toBe(true);
      await page.evaluate(()=>window.shortcutScope.input.focus());
      await page.keyboard.press('k');await page.keyboard.press('m');await page.keyboard.press('ArrowRight');
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      expect(await page.evaluate(()=>window.shortcutScope.snap())).toEqual({
        value:'km',paused:true,time:0,muted:true,inputFocused:true,
        events:[{key:'k',trusted:true,prevented:false},{key:'m',trusted:true,prevented:false},{key:'ArrowRight',trusted:true,prevented:false}]
      });
      // The focused player surface, not the consumer input, still owns
      // the same actual native shortcut commands.
      await page.evaluate(()=>window.shortcutScope.root.focus());
      await page.keyboard.press('k');
      await expect.poll(()=>page.evaluate(()=>!window.shortcutScope.video.paused&&window.shortcutScope.video.currentTime>0)).toBe(true);
      await page.keyboard.press('m');
      await expect.poll(()=>page.evaluate(()=>window.shortcutScope.video.muted)).toBe(false);
      await page.keyboard.press('ArrowRight');
      await expect.poll(()=>page.evaluate(()=>window.shortcutScope.video.currentTime>=5)).toBe(true);
      await page.keyboard.press('k');
      await expect.poll(()=>page.evaluate(()=>window.shortcutScope.video.paused)).toBe(true);
      const observed=await page.evaluate(()=>window.shortcutScope.snap());
      expect(observed.inputFocused).toBe(false);expect(observed.value).toBe('km');
      expect(observed.events.slice(3)).toEqual([
        {key:'k',trusted:true,prevented:true},{key:'m',trusted:true,prevented:true},
        {key:'ArrowRight',trusted:true,prevented:true},{key:'k',trusted:true,prevented:true}
      ]);
    }finally{await page.evaluate(()=>window.shortcutScope.close())}
  });
}

test('settings never expose stale choices while loading and recover confirmed selection after a rejected command',async({page})=>{
  const root=page.locator('#accessible-0'),settings=root.getByRole('button',{name:'Settings'});
  await settings.click();
  const quality=root.getByRole('combobox',{name:'Quality'});
  await expect(quality).toHaveValue('auto');
  await settings.click();
  await page.evaluate(()=>window.accessibilityTest[0].hold());
  await settings.click();
  await expect(quality).toBeDisabled();
  await expect(quality.locator('option')).toHaveCount(0);
  await page.evaluate(()=>window.accessibilityTest[0].release());
  await expect(quality).toBeEnabled();
  await quality.selectOption('high');
  await expect(root.locator('.vp-status')).toHaveText('Quality unavailable');
  await expect(quality).toHaveValue('auto');
});

test('automated WCAG checks of the mounted control surface',async({page})=>{
  const root=page.locator('#accessible-0');
  await root.getByRole('button',{name:'Settings'}).click();
  await expect(root.getByRole('combobox',{name:'Quality'})).toHaveValue('auto');
  await page.addScriptTag({url:'/node_modules/axe-core/axe.min.js'});
  const violations=await page.evaluate(async()=>{
    const result=await window.axe.run(document.querySelector('#accessible-0 .vp-layer'),{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});
    return result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target)}));
  });
  expect(violations).toEqual([]);
});

test('volume zero updates the mute icon even when its action label is unchanged',async({page})=>{
  const root=page.locator('#accessible-0');
  const mute=root.getByRole('button',{name:'Mute',exact:true});
  const volume=root.getByRole('slider',{name:'Volume'});
  const original=await mute.locator('svg').innerHTML();
  await page.evaluate(()=>window.accessibilityTest[0].player.setVolume(0));
  await expect(volume).toHaveAttribute('aria-valuetext','0%');
  const silent=await mute.locator('svg').innerHTML();
  expect(silent).not.toBe(original);
  await page.evaluate(()=>window.accessibilityTest[0].player.setVolume(.5));
  await expect(volume).toHaveAttribute('aria-valuetext','50%');
  expect(await mute.locator('svg').innerHTML()).toBe(original);
});

test('open settings reflect external track changes and ignore a second pending selection',async({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='dynamic-settings';root.style.width='640px';root.append(video);document.body.append(root);
    let qualities=[{id:'auto',label:'Auto',active:true},{id:'low',label:'Low',active:false}],audio=[],text=[],readCount=0;
    let complete;const calls=[];const listeners=new Set();
    const emit=()=>{for(const listener of listeners)listener()};
    const p=createVideoPlayer({getState:()=>({paused:true,ended:false,currentTime:0,duration:100,playbackRate:1,volume:1,muted:false}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},getQualities(){readCount++;return qualities},setQuality(id){calls.push(id);return new Promise(resolve=>{complete=()=>{qualities=qualities.map(q=>({...q,active:q.id===id}));emit();resolve()}})},getAudioTracks(){return audio},setAudioTrack(){},getTextTracks(){return text},setTextTrack(){}});
    const view=mountVideoView(root,p,{video,autoChapters:false,settingsRefreshInterval:250});
    window.dynamicSettings={view,p,calls,reads:()=>readCount,change(){qualities=[...qualities,{id:'high',label:'High',active:false}];audio=[{id:'en',label:'English',language:'en',active:true},{id:'fr',label:'French',language:'fr',active:false}];text=[{id:'en',label:'English',language:'en',kind:'subtitles',active:false}];emit()},complete(){complete()}};
  });
  const root=page.locator('#dynamic-settings'),settings=root.getByRole('button',{name:'Settings'});
  await settings.click();
  const quality=root.getByRole('combobox',{name:'Quality'});
  await expect(quality).toHaveValue('auto');
  await page.evaluate(()=>window.dynamicSettings.change());
  await expect(quality.locator('option')).toHaveCount(3);
  await expect(root.getByRole('combobox',{name:'Audio track'})).toBeVisible();
  await expect(root.getByRole('combobox',{name:'Subtitles'})).toBeVisible();
  await quality.selectOption('low');
  await expect(quality).toHaveAttribute('aria-disabled','true');
  await quality.evaluate(el=>{el.value='high';el.dispatchEvent(new Event('change',{bubbles:true}))});
  await expect(quality).toHaveValue('low');
  expect(await page.evaluate(()=>window.dynamicSettings.calls)).toEqual(['low']);
  await page.evaluate(()=>window.dynamicSettings.complete());
  await expect(quality).not.toHaveAttribute('aria-disabled');
  await expect(quality).toHaveValue('low');
  await settings.click();
  const count=await page.evaluate(()=>window.dynamicSettings.reads());
  await page.waitForTimeout(600);
  expect(await page.evaluate(()=>window.dynamicSettings.reads())).toBe(count);
  await page.evaluate(()=>{window.dynamicSettings.view.destroy();window.dynamicSettings.p.destroy()});
});

test('stalled settings read does not block independent audio updates and late responses cannot resurrect a closed disclosure',async({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='independent-settings';root.style.width='640px';root.append(video);document.body.append(root);
    let resolveQuality,qualityReads=0,audioReads=0,audio=[],pending=true;
    const p=createVideoPlayer({getState:()=>({paused:true,ended:false,currentTime:0,duration:100,playbackRate:1,volume:1,muted:false}),subscribe:()=>()=>{},play(){},pause(){},
      getQualities(){qualityReads++;return pending?new Promise(r=>{resolveQuality=r}):[{id:'new',label:'New quality',active:true}]},setQuality(){},
      getAudioTracks(){audioReads++;return audio},setAudioTrack(){}});
    const view=mountVideoView(root,p,{video,autoChapters:false,settingsRefreshInterval:250});
    window.independentSettings={view,p,counts:()=>[qualityReads,audioReads],change(){audio=[{id:'one',label:'One',language:'en',active:true},{id:'two',label:'Two',language:'fr',active:false}]},release(){pending=false;resolveQuality([{id:'old',label:'Old quality',active:true}])},unblock(){pending=false}};
  });
  const root=page.locator('#independent-settings'),settings=root.getByRole('button',{name:'Settings'});
  await settings.click();
  const quality=root.getByRole('combobox',{name:'Quality'});
  await expect(quality).toBeDisabled();
  await page.evaluate(()=>window.independentSettings.change());
  await expect(root.getByRole('combobox',{name:'Audio track'})).toBeVisible();
  expect((await page.evaluate(()=>window.independentSettings.counts()))[0]).toBe(1);
  await settings.click();
  const before=await page.evaluate(()=>window.independentSettings.counts());
  await page.evaluate(()=>window.independentSettings.unblock());
  await settings.click();
  await expect(quality).toHaveValue('new');
  await page.evaluate(()=>window.independentSettings.release());
  await expect(quality).toHaveValue('new');
  expect(await quality.locator('option').allTextContents()).toEqual(['New quality']);
  expect((await page.evaluate(()=>window.independentSettings.counts()))[0]).toBeGreaterThan(before[0]);
  await page.evaluate(()=>{window.independentSettings.view.destroy();window.independentSettings.p.destroy()});
});

test('fatal playback error remains visible through unrelated commands and clears on confirmed recovery',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.style.width='640px';root.append(video);document.body.append(root);
    const listeners=new Set(),errors=new Set();
    let muted=false,failMute=false;
    const emit=()=>{for(const listener of listeners)listener()};
    const p=createVideoPlayer({getState:()=>({paused:true,ended:false,currentTime:0,duration:100,playbackRate:1,volume:1,muted}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},play(){},pause(){},loadSource(){emit()},setMuted(value){if(failMute)throw Error('Mute failed');muted=value;emit()}});
    const view=mountVideoView(root,p,{video,autoChapters:false});
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const settle=async()=>{await frame();await frame();await frame()};
    await settle();
    const status=root.querySelector('[data-vp=status]'),mute=root.querySelector('[data-vp=mute]');
    const error=(message,fatal)=>{for(const listener of errors)listener({provider:'test',code:'x',message,fatal})};
    error('Fatal decode failure',true);mute.click();await settle();
    const afterMute={message:status.textContent,visible:!status.hidden};
    failMute=true;mute.click();await settle();
    const afterRejectedCommand={message:status.textContent,visible:!status.hidden};
    error('Temporary problem',false);
    const afterRecoverable=status.textContent;
    video.dispatchEvent(new Event('playing'));await settle();
    const recovered=status.hidden;
    error('New fatal failure',true);
    await p.loadSource({kind:'custom',src:'next'});await settle();
    const sourceCleared=status.hidden;
    view.destroy();p.destroy();root.remove();
    return {afterMute,afterRejectedCommand,afterRecoverable,recovered,sourceCleared,subscriptions:listeners.size+errors.size};
  });
  expect(result).toEqual({afterMute:{message:'Fatal decode failure',visible:true},afterRejectedCommand:{message:'Fatal decode failure',visible:true},afterRecoverable:'Fatal decode failure',recovered:true,sourceCleared:true,subscriptions:0});
});

test('pending timeline and display queries do not block playback, and stale auxiliary results cannot cross sources',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.style.width='640px';root.append(video);document.body.append(root);
    let resolveTimeline,resolveDisplay,revision=0,time=10,paused=true,failTimeline=false;
    const oldTimeline=new Promise(r=>{resolveTimeline=r}),oldDisplay=new Promise(r=>{resolveDisplay=r});
    const listeners=new Set();
    const counts={state:0,timeline:0,display:0};
    const emit=()=>{for(const listener of listeners)listener()};
    const p=createVideoPlayer({
      getState(){counts.state++;return {paused,ended:false,currentTime:time,duration:100,volume:1,muted:false,playbackRate:1}},
      getTimeline(){counts.timeline++;if(failTimeline)throw Error('timeline unavailable');return revision===0?oldTimeline:{buffered:[[0,20]],seekable:[[0,100]]}},
      getDisplayState(){counts.display++;return revision===0?oldDisplay:{fullscreen:false,pictureInPicture:false}},
      subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},loadSource(){revision++;time=4;paused=true;emit()},
      play(){paused=false;emit()},pause(){paused=true;emit()},seek(value){time=value;emit()},requestFullscreen(){},exitFullscreen(){}
    });
    const view=mountVideoView(root,p,{video,autoChapters:false,hideDelay:0});
    const frame=()=>new Promise(r=>requestAnimationFrame(r)),settle=async()=>{await frame();await frame();await frame()};
    await settle();
    const current=root.querySelector('[data-vp=current]'),play=root.querySelector('[data-vp=play]'),seek=root.querySelector('[data-vp=seek]'),fullscreen=root.querySelector('[data-vp=fullscreen]');
    const initial={time:current.textContent,play:play.getAttribute('aria-label'),seek:!seek.disabled};
    play.click();time=27;
    for(let i=0;i<1000;i++)emit();
    await settle();
    const during={time:current.textContent,play:play.getAttribute('aria-label'),timelineReads:counts.timeline,displayReads:counts.display};
    await p.loadSource({kind:'custom',src:'next'});await settle();
    const updated={time:current.textContent,segments:root.querySelector('[data-vp=buffered]').children.length,fullscreen:fullscreen.getAttribute('aria-label')};
    resolveTimeline({buffered:[[0,99],[100,101]],seekable:[[0,101]]});
    resolveDisplay({fullscreen:true,pictureInPicture:true});
    await settle();
    const late={time:current.textContent,segments:root.querySelector('[data-vp=buffered]').children.length,fullscreen:fullscreen.getAttribute('aria-label')};
    failTimeline=true;time=18;emit();await settle();
    const failure={time:current.textContent,segments:root.querySelector('[data-vp=buffered]').children.length,enabled:!seek.disabled};
    view.destroy();p.destroy();root.remove();
    return {initial,during,updated,late,failure,subscriptions:listeners.size};
  });
  expect(result).toEqual({initial:{time:'0:10',play:'Play',seek:true},during:{time:'0:27',play:'Pause',timelineReads:1,displayReads:1},updated:{time:'0:04',segments:1,fullscreen:'Fullscreen'},late:{time:'0:04',segments:1,fullscreen:'Fullscreen'},failure:{time:'0:18',segments:0,enabled:true},subscriptions:0});
});

test('silent source loading invalidates view and analytics without provider events',async({page})=>{
  const result=await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const {createVideoAnalytics}=await import('/src/plugins/analytics.js');
    const root=document.createElement('div'),video=document.createElement('video');root.style.width='640px';root.append(video);document.body.append(root);
    let time=70,quality='old',complete,fail;
    const provider={
      getState:()=>({paused:true,ended:false,currentTime:time,duration:100,loading:false,volume:1,muted:false,playbackRate:1}),
      getTimeline:()=>({buffered:[[0,time]],seekable:[[0,100]]}),
      getQualities:()=>[{id:quality,label:quality,active:true}],setQuality(){},
      subscribe:()=>()=>{},play(){},pause(){},seek(t){time=t},
      loadSource(source){return new Promise((resolve,reject)=>{complete=()=>{time=3;quality=source.src;resolve()};fail=reject})}
    };
    const player=createVideoPlayer(provider);
    const analytics=createVideoAnalytics(player);player.use(analytics.plugin);
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
    const frame=()=>new Promise(r=>requestAnimationFrame(r)),settle=async()=>{await frame();await frame();await frame()};
    await settle();
    const current=root.querySelector('[data-vp=current]'),seek=root.querySelector('[data-vp=seek]'),spinner=root.querySelector('[data-vp=loading]'),menu=root.querySelector('[data-vp=menu]');
    const settings=root.querySelector('[data-vp=settings]'),qualities=root.querySelector('[data-vp=quality]');
    settings.click();await settle();
    const initial={time:current.textContent,quality:qualities.value};
    const request=player.loadSource({kind:'custom',src:'new'});
    await settle();
    const pending={time:current.textContent,seekDisabled:seek.disabled,spinner:!spinner.hidden,menuClosed:menu.hidden,qualityOptions:qualities.options.length,phase:analytics.getMetrics().phase};
    complete();await request;await settle();
    settings.click();await settle();
    const loaded={time:current.textContent,seekEnabled:!seek.disabled,spinner:!spinner.hidden,quality:qualities.value,phase:analytics.getMetrics().phase,position:analytics.getMetrics().lastPosition};
    const second=player.loadSource({kind:'custom',src:'broken'});
    const rejected=second.catch(error=>error.message);
    await settle();fail(Error('network error'));const error=await rejected;await settle();
    const failed={error,spinner:!spinner.hidden,time:current.textContent,sourceLoading:player.sourceLoading};
    view.destroy();player.destroy();root.remove();
    return {initial,pending,loaded,failed};
  });
  expect(result).toEqual({initial:{time:'1:10',quality:'old'},pending:{time:'–:––',seekDisabled:true,spinner:true,menuClosed:true,qualityOptions:0,phase:'loading'},loaded:{time:'0:03',seekEnabled:true,spinner:false,quality:'new',phase:'paused',position:3},failed:{error:'network error',spinner:false,time:'0:03',sourceLoading:false}});
});

test('native focus transitions into settings keep playback controls operable',async({page})=>{
  const root=page.locator('#accessible-0'),settings=root.getByRole('button',{name:'Settings'}),menu=root.getByRole('group',{name:'Playback settings'}),rate=root.getByRole('combobox',{name:'Playback speed'}),outside=page.locator('#outside');
  await settings.click();
  await expect(rate).toBeEnabled();
  // Programmatic focus completes within one JS turn. These actual keyboard
  // and pointer interactions exercise the native focusout/focusin boundary.
  await page.keyboard.press('Tab');
  await expect(rate).toBeFocused();
  await expect(settings).toHaveAttribute('aria-expanded','true');
  await page.keyboard.press('ArrowDown');
  await expect(rate).toHaveValue('1.25');
  await expect.poll(()=>page.evaluate(async()=>{
    const state=await window.accessibilityTest[0].player.getState();return state.playbackRate;
  })).toBe(1.25);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(settings).toBeFocused();
  await settings.click();
  await expect(rate).toBeEnabled();
  await rate.click();
  await expect(rate).toBeFocused();
  await expect(menu).toBeVisible();
  // A native select popup can consume the first Escape; outside pointer
  // dismissal must still operate without stealing focus from its destination.
  await page.keyboard.press('Escape');
  await outside.click();
  await expect(menu).toBeHidden();
  await expect(outside).toBeFocused();
  // A host can redirect focus during the original focusout. Do not retain
  // a disclosure merely because relatedTarget initially pointed inside it.
  await settings.click();
  await expect(rate).toBeEnabled();
  await page.evaluate(()=>{
    const root=window.accessibilityTest[0].root;
    root.addEventListener('focusout',event=>{
      if(event.relatedTarget?.dataset.vp==='rate')document.querySelector('#outside').focus();
    },{once:true});
  });
  await page.keyboard.press('Tab');
  await expect(outside).toBeFocused();
  await expect(menu).toBeHidden();
});

test('native settings focus stays in the owning iframe disclosure',async({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const frame=document.createElement('iframe');frame.id='view-focus-frame';frame.style.cssText='width:750px;height:450px;border:0';document.body.prepend(frame);
    const doc=frame.contentDocument,style=doc.createElement('link'),root=doc.createElement('div'),video=doc.createElement('video');
    style.rel='stylesheet';style.href=location.origin+'/src/styles.css';const loaded=new Promise((resolve,reject)=>{style.onload=resolve;style.onerror=reject});doc.head.append(style);await loaded;
    root.id='iframe-player';root.style.width='640px';root.append(video);doc.body.append(root);
    const outside=doc.createElement('button');outside.id='iframe-outside';outside.textContent='Outside';doc.body.append(outside);
    let state={paused:true,ended:false,currentTime:8,duration:30,playbackRate:1};const listeners=new Set();
    const player=createVideoPlayer({getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},seek(){},setPlaybackRate(rate){state={...state,playbackRate:rate};for(const fn of listeners)fn()}});
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
    window.iframeFocusFixture={frame,view,player};
  });
  const frame=page.frameLocator('#view-focus-frame'),settings=frame.getByRole('button',{name:'Settings'}),rate=frame.getByRole('combobox',{name:'Playback speed'}),menu=frame.getByRole('group',{name:'Playback settings'});
  try{
    await settings.click();await expect(rate).toBeEnabled();
    await page.keyboard.press('Tab');await expect(rate).toBeFocused();await expect(menu).toBeVisible();
    await page.keyboard.press('ArrowDown');await expect(rate).toHaveValue('1.25');
    await page.keyboard.press('Escape');await expect(menu).toBeHidden();await expect(settings).toBeFocused();
    await settings.click();await expect(rate).toBeEnabled();await rate.click();await expect(rate).toBeFocused();await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');await frame.locator('#iframe-outside').click();await expect(menu).toBeHidden();
  }finally{await page.evaluate(()=>{const f=window.iframeFocusFixture;f.view.destroy();f.player.destroy();f.frame.remove()})}
});

test('settled focus review retires on reopening and teardown, without breaking control auto-hide',async({page})=>{
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const root=document.createElement('div'),video=document.createElement('video');root.id='focus-review';root.style.width='640px';root.append(video);document.body.prepend(root);
    let state={paused:true,ended:false,currentTime:8,duration:30,playbackRate:1};const listeners=new Set();
    const player=createVideoPlayer({getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},play(){},pause(){},seek(){},setPlaybackRate(){} });
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:40});
    const track=operation=>{
      const set=window.setTimeout,clear=window.clearTimeout,pending=new Set();let peak=0;
      window.setTimeout=(fn,delay,...args)=>{
        if(delay!==0)return set.call(window,fn,delay,...args);
        const id=set.call(window,(...values)=>{pending.delete(id);fn(...values)},delay,...args);
        pending.add(id);peak=Math.max(peak,pending.size);return id;
      };
      window.clearTimeout=id=>{pending.delete(id);return clear.call(window,id)};
      try{const before=operation();return {before,pending:pending.size,peak};}
      finally{window.setTimeout=set;window.clearTimeout=clear;}
    };
    window.focusReviewFixture={root,view,player,track,setPlaying(){state={...state,paused:false};for(const fn of listeners)fn()}};
  });
  const root=page.locator('#focus-review'),settings=root.getByRole('button',{name:'Settings'}),rate=root.getByRole('combobox',{name:'Playback speed'}),menu=root.getByRole('group',{name:'Playback settings'}),layer=root.locator('.vp-layer'),outside=page.locator('#outside');
  try{
    await settings.click();await expect(rate).toBeEnabled();await rate.focus();
    const reopen=await page.evaluate(()=>{
      const f=window.focusReviewFixture,settings=f.root.querySelector('[data-vp=settings]'),rate=f.root.querySelector('[data-vp=rate]'),outside=document.querySelector('#outside');
      return f.track(()=>{settings.focus();rate.focus();outside.focus();settings.click();settings.click();return settings.getAttribute('aria-expanded')});
    });
    expect(reopen).toEqual({before:'true',pending:0,peak:1});
    await expect(menu).toBeVisible();
    await settings.click();await expect(menu).toBeHidden();
    // Auto-hide still respects focus inside the controls and resumes after
    // a real departure from them while playing.
    await page.mouse.move(2,2);
    await settings.focus();
    await page.evaluate(()=>window.focusReviewFixture.setPlaying());
    await page.waitForTimeout(100);
    await expect(layer).not.toHaveClass(/vp-idle/);
    await outside.focus();
    await expect(layer).toHaveClass(/vp-idle/);
    await settings.focus();await expect(layer).not.toHaveClass(/vp-idle/);
    await settings.click();await expect(rate).toBeEnabled();await rate.focus();
    const destroyed=await page.evaluate(()=>{
      const f=window.focusReviewFixture,outside=document.querySelector('#outside');
      return f.track(()=>{outside.focus();f.view.destroy();return f.root.querySelectorAll('.vp-layer').length});
    });
    expect(destroyed).toEqual({before:0,pending:0,peak:1});
  }finally{await page.evaluate(()=>{const f=window.focusReviewFixture;f.view.destroy();f.player.destroy();f.root.remove()})}
});

async function mountSettingsTree(page,mode){
  await page.evaluate(async mode=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {mountVideoView}=await import('/src/view.js');
    const wrapper=document.createElement('div'),documentOutside=document.createElement('input');
    documentOutside.id='settings-document-outside';wrapper.append(documentOutside);document.body.prepend(wrapper);
    let tree=wrapper;
    if(mode!=='light'){
      const host=document.createElement('div');wrapper.append(host);
      tree=host.attachShadow({mode:mode==='closed'?'closed':'open'});
      if(mode==='nested'){
        const nested=document.createElement('div');tree.append(nested);
        tree=nested.attachShadow({mode:'closed'});
      }
      const style=document.createElement('style');style.textContent=await (await fetch('/src/styles.css')).text();
      tree.append(style);
    }
    const root=document.createElement('div'),video=document.createElement('video'),outside=document.createElement('input');
    root.style.cssText='width:640px;height:360px';root.append(video);tree.append(root,outside);
    let state={paused:true,ended:false,currentTime:8,duration:30,playbackRate:1},pip=false;
    const listeners=new Set(),commands=[],emit=()=>{for(const listener of listeners)listener()};
    const player=createVideoPlayer({
      getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      play(){state={...state,paused:false};emit()},pause(){state={...state,paused:true};emit()},seek(t){state={...state,currentTime:t};emit()},
      setPlaybackRate(rate){commands.push(['rate',rate]);state={...state,playbackRate:rate};emit()},
      getDisplayState:()=>({fullscreen:null,pictureInPicture:pip}),
      requestPictureInPicture(){commands.push(['pip',true]);pip=true;emit()},
      exitPictureInPicture(){commands.push(['pip',false]);pip=false;emit()}
    });
    const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:50,settingsRefreshInterval:60000});
    const find=name=>root.querySelector('[data-vp='+name+']');
    const elements={settings:find('settings'),menu:find('menu'),rate:find('rate'),pip:find('pip'),outside,documentOutside};
    const trusted=[];
    for(const [name,element] of Object.entries(elements)){
      for(const type of ['pointerdown','click','keydown','focusin'])
        element.addEventListener(type,event=>{if(event.isTrusted)trusted.push([name,type,event.key??null])});
    }
    window.settingsTree={root,wrapper,player,view,commands,trusted,elements,
      playing(){state={...state,paused:false};emit()}};
  },mode);
}

async function settingsTreeClick(page,name){
  const point=await page.evaluate(name=>{
    const element=window.settingsTree.elements[name];
    element.scrollIntoView({block:'nearest'});
    const box=element.getBoundingClientRect();
    return {x:box.x+box.width/2,y:box.y+box.height/2};
  },name);
  await page.mouse.click(point.x,point.y);
}

async function settingsTreeState(page){
  return page.evaluate(async()=>{
    const {elements,root,player,commands,trusted}=window.settingsTree;
    const focused=root.getRootNode().activeElement;
    return {open:!elements.menu.hidden,expanded:elements.settings.getAttribute('aria-expanded'),observedRate:(await player.getState()).playbackRate,
      ready:!elements.rate.disabled&&!elements.pip.disabled,pip:elements.pip.textContent,
      focused:Object.keys(elements).find(name=>elements[name]===focused)??null,
      documentOutsideFocused:document.activeElement===elements.documentOutside,
      idle:root.querySelector('.vp-layer').classList.contains('vp-idle'),commands:commands.slice(),trusted:trusted.slice()};
  });
}

async function unmountSettingsTree(page){
  await page.evaluate(()=>{const {view,player,wrapper}=window.settingsTree;view.destroy();player.destroy();wrapper.remove()});
}

for(const mode of ['light','open','closed','nested']){
  test('trusted settings pointer actions stay local to the '+mode+' tree',async({page})=>{
    await mountSettingsTree(page,mode);
    try{
      await settingsTreeClick(page,'settings');
      await expect.poll(async()=>{const {open,ready}=await settingsTreeState(page);return open&&ready}).toBe(true);
      await settingsTreeClick(page,'pip');
      await expect.poll(async()=>{const {open,commands,pip}=await settingsTreeState(page);return {open,commands,pip}}).toEqual({open:true,commands:[['pip',true]],pip:'Exit picture in picture'});
      await settingsTreeClick(page,'pip');
      await expect.poll(async()=>{const {open,commands,pip}=await settingsTreeState(page);return {open,commands,pip}}).toEqual({open:true,commands:[['pip',true],['pip',false]],pip:'Picture in picture'});
      await settingsTreeClick(page,'settings');
      await expect.poll(async()=>(await settingsTreeState(page)).open).toBe(false);

      await settingsTreeClick(page,'settings');
      await expect.poll(async()=>(await settingsTreeState(page)).ready).toBe(true);
      await settingsTreeClick(page,'outside');
      await expect.poll(async()=>{const {open,focused}=await settingsTreeState(page);return {open,focused}}).toEqual({open:false,focused:'outside'});

      await settingsTreeClick(page,'settings');
      await expect.poll(async()=>(await settingsTreeState(page)).ready).toBe(true);
      await settingsTreeClick(page,'documentOutside');
      await expect.poll(async()=>{const {open,documentOutsideFocused}=await settingsTreeState(page);return {open,documentOutsideFocused}}).toEqual({open:false,documentOutsideFocused:true});
      const {trusted}=await settingsTreeState(page);
      expect(trusted.filter(([name,type])=>name==='pip'&&type==='click')).toHaveLength(2);
      expect(trusted).toContainEqual(['outside','pointerdown',null]);
      expect(trusted).toContainEqual(['documentOutside','pointerdown',null]);
    }finally{await unmountSettingsTree(page)}
  });

  test('trusted settings keyboard focus remains local to the '+mode+' tree',async({page})=>{
    await mountSettingsTree(page,mode);
    try{
      await settingsTreeClick(page,'settings');
      await expect.poll(async()=>{const {open,ready}=await settingsTreeState(page);return open&&ready}).toBe(true);
      await page.evaluate(()=>window.settingsTree.elements.settings.focus());
      await page.keyboard.press('Tab');
      // Observe after the deferred focusout review, not merely before it.
      await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,0)));
      expect(await settingsTreeState(page)).toMatchObject({open:true,expanded:'true',focused:'rate'});
      await page.keyboard.press('ArrowDown');
      await expect.poll(async()=>{const {open,focused,observedRate,commands}=await settingsTreeState(page);return {open,focused,observedRate,commands}}).toEqual({open:true,focused:'rate',observedRate:1.25,commands:[['rate',1.25]]});
      await page.keyboard.press('Escape');
      await expect.poll(async()=>{const {open,focused}=await settingsTreeState(page);return {open,focused}}).toEqual({open:false,focused:'settings'});

      // Focus in the controls prevents auto-hide even when document-level
      // activeElement is a shadow host.
      await page.mouse.move(2,2);
      await page.evaluate(()=>window.settingsTree.playing());
      await page.waitForTimeout(125);
      expect(await settingsTreeState(page)).toMatchObject({idle:false,focused:'settings'});
      await page.evaluate(()=>window.settingsTree.elements.documentOutside.focus());
      await expect.poll(async()=>{const {idle,documentOutsideFocused}=await settingsTreeState(page);return {idle,documentOutsideFocused}}).toEqual({idle:true,documentOutsideFocused:true});
      await page.evaluate(()=>window.settingsTree.elements.settings.focus());
      await expect.poll(async()=>(await settingsTreeState(page)).idle).toBe(false);
      await page.keyboard.press('Enter');
      await expect.poll(async()=>{const {open,ready}=await settingsTreeState(page);return open&&ready}).toBe(true);
      await page.keyboard.press('Tab');
      await page.evaluate(()=>window.settingsTree.elements.documentOutside.focus());
      await expect.poll(async()=>{const {open,documentOutsideFocused}=await settingsTreeState(page);return {open,documentOutsideFocused}}).toEqual({open:false,documentOutsideFocused:true});
      const {trusted}=await settingsTreeState(page);
      expect(trusted).toContainEqual(['settings','keydown','Tab']);
      expect(trusted).toContainEqual(['rate','keydown','ArrowDown']);
      expect(trusted).toContainEqual(['rate','keydown','Escape']);
    }finally{await unmountSettingsTree(page)}
  });
}
