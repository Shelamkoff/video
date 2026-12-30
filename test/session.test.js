import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,SourceCommandInProgressError} from '../src/index.js';
import {createVideoSessionManager,createBrowserSessionOpener,NoVideoSourceError,VideoSessionCleanupError,PreparedVideoSourceUnavailableError} from '../src/session.js';
import {createVideoPlaylist} from '../src/playlist.js';

const source=(kind,src=kind)=>({kind,src});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<60;i++)await Promise.resolve()}
function resources(source,log,{seek=true,dispose,read,volume}={}){
  const states=new Set(),errors=new Set(),saved=[];
  const provider={
    getState:read??(()=>({currentTime:source.src.length,duration:100,paused:true,ended:false})),
    subscribe(fn){states.add(fn);saved.push(fn);return()=>states.delete(fn)},
    subscribeErrors(fn){errors.add(fn);saved.push(fn);return()=>errors.delete(fn)},
    play(){log.push('play:'+source.src)},pause(){log.push('pause:'+source.src)},
    ...(seek?{seek(value){log.push('seek:'+value)},getTimeline:()=>({buffered:[],seekable:[[0,100]]})}:{}),
    ...(volume?{setVolume:volume}:{})
  };
  const player=createVideoPlayer(provider);
  let closing;
  const session={source,player,destroy(){
    if(!closing){player.destroy();log.push('close:'+source.src);closing=Promise.resolve().then(()=>dispose?.())}
    return closing;
  }};
  return {session,states,errors,saved,emit(){for(const fn of states)fn()},error(){for(const fn of errors)fn({provider:'test',code:'x',message:source.src,fatal:true})}};
}

test('stable public controller retains plugins and subscriptions across a mixed playlist',async()=>{
  const log=[],entries=[];
  const manager=createVideoSessionManager({openSource(request){log.push('open:'+request.src);const entry=resources(request,log,{seek:request.kind==='native'});entries.push(entry);return entry.session}});
  const player=manager.player,seen=[],errors=[];
  player.subscribe(()=>seen.push(player.sourceRevision));player.subscribeErrors(error=>errors.push(error.message));
  let installed=0,removed=0;
  player.use({id:'test',setup({player:owner,onCleanup}){assert.equal(owner,player);installed++;onCleanup(()=>{removed++})}});
  assert.equal(player.capabilities.source,true);assert.equal(player.capabilities.seek,false);
  assert.equal((await player.getState()).duration,null);
  await assert.rejects(player.play(),NoVideoSourceError);
  const list=createVideoPlaylist(player,[{id:'one',source:source('native','first')},{id:'two',source:source('embed','second')}]);
  await list.next({play:true});assert.equal(manager.player,player);assert.equal(manager.source.src,'first');
  assert.equal(player.capabilities.seek,true);await player.seek(10);
  entries[0].error();entries[0].emit();assert.deepEqual(errors,['first']);
  const initialNotifications=seen.length;
  await list.next({play:true});assert.equal(manager.source.src,'second');assert.equal(player.sourceRevision,2);
  assert.equal(player.capabilities.seek,false);await assert.rejects(player.seek(2),{name:'UnsupportedOperationError'});
  for(const callback of entries[0].saved)callback({provider:'stale',message:'obsolete'});
  entries[1].error();assert.deepEqual(errors,['first','second']);
  assert.ok(seen.length>initialNotifications);assert.equal(installed,1);assert.equal(removed,0);
  assert.deepEqual(log,['open:first','play:first','seek:10','close:first','open:second','play:second']);
  list.destroy();
  const closing=manager.destroy();assert.equal(manager.destroy(),closing);await closing;
  assert.equal(removed,1);assert.equal(player.destroyed,true);assert.equal(manager.source,null);
  assert.equal(entries[1].states.size+entries[1].errors.size,0);
  assert.equal(log.at(-1),'close:second');
});

test('switch awaits disposal before opening and detaches old reads and callbacks',async()=>{
  const log=[],gate=deferred(),held=deferred();
  let first;
  const manager=createVideoSessionManager({openSource(request){
    log.push('open:'+request.src);
    if(request.src==='a'){first=resources(request,log,{read:()=>held.promise,dispose:()=>gate.promise});return first.session}
    return resources(request,log).session;
  }});
  const player=manager.player;
  await manager.open(source('native','a'));
  const reading=player.getState(),switching=manager.open(source('custom','bb'));
  await flush();assert.deepEqual(log,['open:a','close:a']);
  assert.equal(manager.source,null);assert.equal((await player.getState()).loading,true);
  await assert.rejects(manager.open(source('custom','c')),{name:'SourceLoadInProgressError'});
  gate.resolve();await switching;
  held.resolve({duration:999,currentTime:900});assert.equal((await reading).duration,null);
  assert.equal((await player.getState()).currentTime,2);
  assert.deepEqual(log,['open:a','close:a','open:bb']);
  await manager.destroy();
});

test('opening failure leaves no selected source; another valid open can recover',async()=>{
  const log=[];
  const manager=createVideoSessionManager({openSource(request){
    log.push('open:'+request.src);if(request.src==='bad')throw Error('opening failed');
    return resources(request,log).session;
  }});
  await manager.open(source('native','a'));
  await assert.rejects(manager.open(source('native','bad')),/opening failed/);
  assert.equal(manager.source,null);assert.equal((await manager.player.getState()).duration,null);
  await manager.open(source('native','c'));
  assert.equal(manager.source.src,'c');assert.equal(manager.player.sourceRevision,3);
  assert.deepEqual(log,['open:a','close:a','open:bad','open:c']);
  await manager.destroy();
});

test('failed old-session disposal prevents any new session from opening',async()=>{
  const log=[];
  const manager=createVideoSessionManager({openSource(request){
    log.push('open:'+request.src);return resources(request,log,{dispose:()=>{throw Error('cleanup failed')}}).session;
  }});
  await manager.open(source('native','a'));
  await assert.rejects(manager.open(source('native','b')),AggregateError);
  await assert.rejects(manager.open(source('native','c')),/requires replacement/);
  assert.deepEqual(log,['open:a','close:a']);assert.equal(manager.source,null);
  await manager.destroy();
});

test('destroy during opening aborts and disposes a late result without publishing it',async()=>{
  const gate=deferred(),log=[];let signal;
  const manager=createVideoSessionManager({async openSource(request,openingSignal){
    signal=openingSignal;await gate.promise;return resources(request,log).session;
  }});
  const pending=manager.open(source('native','a')),failure=assert.rejects(pending,{name:'AbortError'});
  await flush();const closing=manager.destroy();assert.equal(signal.aborted,true);
  assert.equal(manager.player.destroyed,true);assert.equal(manager.destroy(),closing);
  gate.resolve();await failure;await closing;
  assert.deepEqual(log,['close:a']);assert.equal(manager.source,null);
});

test('pending non-source mutation cannot cross a switch; fixed providers retain capability snapshots',async()=>{
  const log=[],held=deferred();
  const manager=createVideoSessionManager({openSource(request){return resources(request,log,{volume:()=>held.promise}).session}});
  await manager.open(source('native','a'));
  const volume=manager.player.setVolume(.5);
  await assert.rejects(manager.open(source('native','b')),SourceCommandInProgressError);
  assert.equal(manager.source.src,'a');held.resolve();await volume;
  await manager.open(source('native','b'));await manager.destroy();
  const provider={getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){}};
  const fixed=createVideoPlayer(provider),dynamic=createVideoPlayer(provider,{dynamicCapabilities:true});
  const snapshot=fixed.capabilities;
  provider.seek=()=>{};
  assert.equal(fixed.capabilities,snapshot);assert.equal(fixed.capabilities.seek,false);
  assert.equal(dynamic.capabilities.seek,true);assert.equal(Object.isFrozen(dynamic.capabilities),true);
  fixed.destroy();dynamic.destroy();
  assert.throws(()=>createVideoPlayer(provider,{dynamicCapabilities:1}),TypeError);
});

test('invalid opener results are disposed and destruction refused during setup is nonterminal',async()=>{
  const log=[];
  const manager=createVideoSessionManager({openSource(request){return resources({...request,src:'other'},log).session}});
  let refused;
  const off=manager.player.use({id:'setup',setup(){refused=manager.destroy()}});
  await assert.rejects(refused,/during plugin setup/);assert.equal(manager.player.destroyed,false);off();
  await assert.rejects(manager.open(source('native','a')),TypeError);
  assert.deepEqual(log,['close:other']);await manager.destroy();
});

test('outer player destruction initiates asynchronous session cleanup',async()=>{
  const log=[],gate=deferred();
  const manager=createVideoSessionManager({openSource(request){return resources(request,log,{dispose:()=>gate.promise}).session}});
  await manager.open(source('native','a'));
  manager.player.destroy();assert.equal(manager.source,null);
  const closing=manager.destroy();let settled=false;closing.then(()=>{settled=true});
  await flush();assert.equal(settled,false);gate.resolve();await closing;
  assert.deepEqual(log,['close:a']);
});


test('reentrant abort and plugin cleanup share the manager destruction promise',async()=>{
  const wait=deferred(),log=[];let reentered;
  const manager=createVideoSessionManager({async openSource(request,signal){
    signal.addEventListener('abort',()=>{reentered=manager.destroy()},{once:true});
    await wait.promise;return resources(request,log).session;
  }});
  const opening=manager.open(source('native','a')),rejected=assert.rejects(opening,{name:'AbortError'});
  await flush();const closing=manager.destroy();
  assert.equal(reentered,closing);assert.equal(manager.destroy(),closing);
  wait.resolve();await rejected;await closing;
  assert.deepEqual(log,['close:a']);
  const second=createVideoSessionManager({openSource:request=>resources(request,[]).session,onError:()=>{}});
  let nested;
  second.player.use({id:'reenter',setup({onCleanup}){onCleanup(()=>{nested=second.destroy();throw Error('plugin cleanup failed')})}});
  const failure=second.destroy();
  assert.equal(nested,failure);assert.equal(second.destroy(),failure);
  await assert.rejects(failure,AggregateError);
});

test('URL validation rejects asynchronously and late rejected observations cannot contaminate a replacement',async()=>{
  const hold=deferred(),log=[];
  const manager=createVideoSessionManager({openSource(request){return resources(request,log,{read:request.src==='a'?()=>hold.promise:undefined}).session}});
  await assert.rejects(manager.open('javascript:alert(1)'),TypeError);
  await manager.open(source('native','a'));
  const reading=manager.player.getState();
  await manager.open(source('native','b'));
  hold.reject(Error('old provider failed'));
  assert.equal((await reading).duration,null);
  await manager.destroy();
});


function stagedResources(request,log,options){
  const entry=resources(request,log,options);
  return {...entry,session:{...entry.session,activate(){log.push('activate:'+request.src)}}};
}

test('matching preparation is adopted without opening twice and does not change current playback',async()=>{
  const log=[],entries=[];
  const manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource(request){log.push('prepare:'+request.src);const entry=stagedResources(request,log);entries.push(entry);return entry.session}
  });
  const player=manager.player;await manager.open(source('native','first'));
  const revision=player.sourceRevision;
  assert.equal(await manager.prepare(source('native','first')),false);
  assert.equal(await manager.prepare(source('native','next')),true);
  assert.equal(player.sourceRevision,revision);assert.equal(manager.source.src,'first');
  assert.equal(manager.preparedSource.src,'next');assert.equal(entries[0].states.size,0);
  await assert.rejects(manager.prepare(source('native','other')),/already reserved/);
  await player.play();await manager.open(source('native','next'));
  assert.equal(manager.preparedSource,null);assert.equal(manager.source.src,'next');
  assert.deepEqual(log,['open:first','prepare:next','play:first','close:first','activate:next']);
  await player.play();await manager.destroy();
  assert.deepEqual(log.slice(-2),['play:next','close:next']);
});

test('different source disposes a prepared session before opening replacement',async()=>{
  const log=[],manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource(request){log.push('prepare:'+request.src);return stagedResources(request,log).session}
  });
  await manager.open(source('native','a'));await manager.prepare(source('native','b'));
  await manager.open(source('native','c'));
  assert.deepEqual(log,['open:a','prepare:b','close:a','close:b','open:c']);
  await manager.prepare(source('native','d'));await manager.destroy();
  assert.equal(log.filter(value=>value==='close:d').length,1);
  assert.equal(log.filter(value=>value==='close:c').length,1);
});

test('clear preparation retains ownership through cooperative late cleanup',async()=>{
  const log=[],gate=deferred();let signal;
  const manager=createVideoSessionManager({
    openSource:request=>resources(request,log).session,
    async prepareSource(request,openingSignal){signal=openingSignal;await gate.promise;return stagedResources(request,log).session}
  });
  const pending=manager.prepare(source('native','b')),rejected=assert.rejects(pending,{name:'AbortError'});
  await flush();const clearing=manager.clearPrepared();
  assert.equal(signal.aborted,true);assert.equal(manager.clearPrepared(),clearing);
  await assert.rejects(manager.prepare(source('native','c')),/reserved/);
  gate.resolve();await rejected;await clearing;
  assert.deepEqual(log,['close:b']);assert.equal(manager.preparedSource,null);
  await manager.destroy();
});

test('a failed speculative open falls back to cold opening; failed disposal is not retried',async()=>{
  const gate=deferred(),log=[],errors=[];
  const manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource:()=>gate.promise,onError:error=>errors.push(error)
  });
  await manager.open(source('native','a'));
  const pending=manager.prepare(source('native','b')),failure=assert.rejects(pending,/prepare failed/);
  const switching=manager.open(source('native','b'));
  await flush();gate.reject(Error('prepare failed'));await failure;await switching;
  assert.deepEqual(log,['open:a','close:a','open:b']);assert.equal(errors.length,1);
  await manager.destroy();
  const broken=createVideoSessionManager({openSource:request=>resources(request,log).session,
    prepareSource:request=>stagedResources(request,log,{dispose:()=>{throw Error('cleanup failed')}}).session});
  await broken.prepare(source('native','staged'));
  await assert.rejects(broken.clearPrepared(),AggregateError);
  await assert.rejects(broken.open(source('native','other')),/requires replacement/);
  await broken.destroy();
});

test('destroy aborts a pending preparation and cleans its late result',async()=>{
  const gate=deferred(),log=[];let signal;
  const manager=createVideoSessionManager({
    openSource:request=>resources(request,log).session,
    async prepareSource(request,openingSignal){signal=openingSignal;await gate.promise;return stagedResources(request,log).session}
  });
  await manager.open(source('native','a'));
  const pending=manager.prepare(source('native','b')),rejected=assert.rejects(pending,{name:'AbortError'});
  await flush();const closing=manager.destroy();assert.equal(signal.aborted,true);
  gate.resolve();await rejected;await closing;
  assert.equal(manager.preparedSource,null);
  assert.equal(log.filter(x=>x==='close:a').length,1);
  assert.equal(log.filter(x=>x==='close:b').length,1);
});

test('prepared activation failure disposes the candidate and never opens a duplicate',async()=>{
  const log=[];
  const manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource(request){const {session}=stagedResources(request,log);return {...session,activate(){throw Error('activation failed')}}}
  });
  await manager.prepare(source('native','b'));
  await assert.rejects(manager.open(source('native','b')),/activation failed/);
  assert.deepEqual(log,['close:b']);assert.equal(manager.source,null);assert.equal(manager.preparedSource,null);
  await manager.destroy();
});


test('a concurrent speculative cleanup failure poisons switching even after the slot is cleared',async()=>{
  const hold=deferred(),log=[];
  const manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log,{dispose:()=>hold.promise}).session},
    prepareSource:request=>stagedResources(request,log,{dispose:()=>{throw Error('uncertain cleanup')}}).session
  });
  await manager.open(source('native','a'));await manager.prepare(source('native','b'));
  const switching=manager.open(source('native','c')),rejected=assert.rejects(switching,/requires replacement/);
  await flush();
  await assert.rejects(manager.clearPrepared(),AggregateError);
  hold.resolve();await rejected;
  assert.deepEqual(log,['open:a','close:a','close:b']);
  await manager.destroy();
});

test('explicit terminal opener failure is not treated as an ordinary recoverable initialization failure',async()=>{
  const error=new VideoSessionCleanupError([Error('cleanup failed')]);
  const manager=createVideoSessionManager({openSource(){throw error}});
  await assert.rejects(manager.open(source('native','a')),value=>value===error);
  await assert.rejects(manager.open(source('native','b')),/requires replacement/);
  await manager.destroy();
});

function fakeDom(){
  const log=[],document={};
  function element(tag){
    const value={tag,ownerDocument:document,children:[],parent:null,hidden:false,inert:false,
      append(child){this.children.push(child);child.parent=this},
      remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);this.parent=null;log.push('remove:'+tag)}
    };
    if(tag==='video')Object.assign(value,{
      src:'',srcObject:null,paused:true,controls:false,
      pause(){this.paused=true;log.push('pause')},
      removeAttribute(name){if(name==='src')this.src='';log.push('clear:'+name)},
      load(){log.push('load')}
    });
    return value;
  }
  document.createElement=element;
  return {container:element('container'),log};
}

test('browser opener owns its native and embed surfaces, and direct destroy begins synchronously',async()=>{
  const {container,log}=fakeDom();
  let configured=0;
  const opener=createBrowserSessionOpener(container,{
    configureVideo(video){configured++;video.autoplay=true},
    createFactories({source,video,surface}){
      if(source.kind==='native')assert.equal(surface.children[0],video);
      else assert.equal(video,undefined);
      return {[source.kind]:()=>({
        provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){},destroy(){log.push('destroy:player')}},
        dispose(){log.push('dispose:engine')}
      })};
    }
  });
  const unrelated={};container.append(unrelated);
  const staged=await opener.prepare(source('native','a'),new AbortController().signal);
  assert.equal(staged.surface.hidden,true);assert.equal(staged.surface.inert,true);
  assert.equal(staged.video.preload,'auto');assert.equal(staged.video.autoplay,false);
  staged.activate();assert.equal(staged.surface.hidden,false);assert.equal(staged.surface.inert,false);
  const closing=staged.destroy();assert.equal(staged.player.destroyed,true);assert.equal(staged.destroy(),closing);
  assert.throws(()=>staged.activate(),/closing/);await closing;
  const embedded=await opener(source('youtube','video'),new AbortController().signal);
  assert.equal(embedded.video,undefined);assert.equal(configured,1);
  await embedded.destroy();
  assert.deepEqual(container.children,[unrelated]);
  await assert.rejects(opener.prepare(source('youtube','video'),new AbortController().signal),{name:'UnsupportedOperationError'});
});

test('browser opener cancellation and initialization failures leave unrelated DOM untouched',async()=>{
  const {container,log}=fakeDom(),unrelated={};container.append(unrelated);
  assert.throws(()=>createBrowserSessionOpener(null),TypeError);
  assert.throws(()=>createBrowserSessionOpener(container,{configureVideo:null}),TypeError);
  const opener=createBrowserSessionOpener(container,{configureVideo(){throw Error('configuration failed')}});
  const controller=new AbortController();controller.abort();
  await assert.rejects(opener(source('native','a'),controller.signal),{name:'AbortError'});
  assert.deepEqual(log,[]);
  await assert.rejects(opener(source('native','a'),new AbortController().signal),/configuration failed/);
  assert.deepEqual(container.children,[unrelated]);
  const uncertain=createBrowserSessionOpener(container,{configureVideo(video){video.pause=()=>{throw Error('pause failed')};throw Error('initialization failed')}});
  await assert.rejects(uncertain(source('native','a'),new AbortController().signal),VideoSessionCleanupError);
  assert.deepEqual(container.children,[unrelated]);
});


test('all supported optional operations route to the current provider; no operation is fabricated',async()=>{
  const calls=[];
  const manager=createVideoSessionManager({openSource(request){
    const provider={
      getState:()=>({paused:true,duration:20}),subscribe:()=>()=>{},
      play(){calls.push('play')},pause(){calls.push('pause')},
      getPlaybackRates:()=>[1,2],getAudioTracks:()=>[{id:'audio',label:'English',language:'en',active:true}],
      getTextTracks:()=>[{id:'text',label:'English',language:'en',kind:'subtitles',active:true}],
      getQualities:()=>[{id:'auto',label:'Auto',active:true}],getTimeline:()=>({buffered:[[0,5]],seekable:[[0,20]]}),
      getDisplayState:()=>({fullscreen:false,pictureInPicture:false}),
      ...Object.fromEntries(['seek','goLive','setVolume','setMuted','setPlaybackRate','setAudioTrack','setTextTrack','setQuality','requestFullscreen','exitFullscreen','requestPictureInPicture','exitPictureInPicture'].map(name=>[name,(...args)=>{calls.push([name,...args])}]))
    };
    const player=createVideoPlayer(provider);
    return {source:request,player,async destroy(){player.destroy()}};
  }});
  await manager.open(source('native','complete'));
  const player=manager.player;
  assert.equal(player.capabilities.errors,true);
  for(const name of ['getPlaybackRates','getAudioTracks','getTextTracks','getQualities'])assert.ok((await player[name]()).length);
  assert.deepEqual(await player.getTimeline(),{buffered:[[0,5]],seekable:[[0,20]]});
  assert.deepEqual(await player.getDisplayState(),{fullscreen:false,pictureInPicture:false});
  const commands=[['seek',4],['goLive'],['setVolume',.3],['setMuted',true],['setPlaybackRate',2],['setAudioTrack','audio'],['setTextTrack',null],['setQuality','auto'],['requestFullscreen'],['exitFullscreen'],['requestPictureInPicture'],['exitPictureInPicture']];
  for(const [name,...args] of commands)await player[name](...args);
  assert.deepEqual(calls,commands);
  await player.pause();assert.equal(calls.at(-1),'pause');
  await manager.destroy();
});

test('same-source preparation pending at switch is awaited, not started again',async()=>{
  const hold=deferred(),log=[];
  const manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    async prepareSource(request){await hold.promise;return stagedResources(request,log).session}
  });
  await manager.open(source('native','a'));
  const prep=manager.prepare(source('native','b'));
  const switching=manager.open(source('native','b'));
  await flush();assert.equal(manager.source,null);assert.equal(manager.player.capabilities.seek,false);
  await assert.rejects(manager.player.pause(),/switching/);
  await assert.rejects(manager.prepare(source('native','c')),/switching/);
  hold.resolve();await prep;await switching;
  assert.deepEqual(log,['open:a','close:a','activate:b']);
  await manager.destroy();
});

test('invalid manager and preparer inputs fail without opening or retaining resources',async()=>{
  assert.throws(()=>createVideoSessionManager(),TypeError);
  assert.throws(()=>createVideoSessionManager({openSource(){},prepareSource:null}),TypeError);
  const plain=createVideoSessionManager({openSource:request=>resources(request,[]).session});
  await assert.rejects(plain.prepare(source('native','a')),{name:'UnsupportedOperationError'});
  await plain.clearPrepared();await plain.destroy();
  await assert.rejects(plain.prepare(source('native','b')),{name:'AbortError'});
  const log=[],manager=createVideoSessionManager({
    openSource:request=>resources(request,log).session,
    prepareSource:request=>resources(request,log).session
  });
  await assert.rejects(manager.prepare(source('native','a')),TypeError);
  assert.deepEqual(log,['close:a']);assert.equal(manager.preparedSource,null);
  await manager.open(source('native','b'));await manager.destroy();
});

test('a late speculative cleanup error is reported to both preparation and clear',async()=>{
  const wait=deferred();
  const manager=createVideoSessionManager({
    openSource:request=>resources(request,[]).session,
    async prepareSource(request){await wait.promise;return stagedResources(request,[],{dispose(){throw Error('cleanup failed')}}).session}
  });
  const pending=manager.prepare(source('native','a')),prepareFailure=assert.rejects(pending,AggregateError);
  await flush();const clearing=manager.clearPrepared(),clearFailure=assert.rejects(clearing,AggregateError);
  wait.resolve();await prepareFailure;await clearFailure;
  assert.equal(manager.preparedSource,null);
  await assert.rejects(manager.open(source('native','b')),/requires replacement/);
  await manager.destroy();
});

test('overlapping non-source commands are counted independently until each settles',async()=>{
  const first=deferred(),second=deferred(),log=[];
  let count=0;
  const manager=createVideoSessionManager({openSource:request=>resources(request,log,{volume:()=>++count===1?first.promise:second.promise}).session});
  await manager.open(source('native','a'));
  const one=manager.player.setVolume(.2),two=manager.player.setVolume(.4);
  first.resolve();await one;
  await assert.rejects(manager.open(source('native','b')),SourceCommandInProgressError);
  second.resolve();await two;
  await manager.open(source('native','b'));await manager.destroy();
});

test('browser opener conservatively rejects aggregate SDK errors as uncertain cleanup',async()=>{
  const {container}=fakeDom();
  const opener=createBrowserSessionOpener(container,{createFactories:()=>({
    native(){throw new AggregateError([Error('open'),Error('cleanup')],'SDK failed')}
  })});
  await assert.rejects(opener(source('native','a'),new AbortController().signal),VideoSessionCleanupError);
  assert.deepEqual(container.children,[]);
});

test('stale choice and display reads cannot report the previous provider after replacement',async()=>{
  const waits=[deferred(),deferred(),deferred(),deferred(),deferred(),deferred()];
  const manager=createVideoSessionManager({openSource(request){
    const player=createVideoPlayer({
      getState:()=>({paused:true}),subscribe:()=>()=>{},play(){},pause(){},
      getPlaybackRates:()=>waits[0].promise,getAudioTracks:()=>waits[1].promise,getTextTracks:()=>waits[2].promise,
      getQualities:()=>waits[3].promise,getTimeline:()=>waits[4].promise,getDisplayState:()=>waits[5].promise
    });
    return {source:request,player,async destroy(){player.destroy()}};
  }});
  await manager.open(source('native','a'));
  const player=manager.player;
  const pending=['getPlaybackRates','getAudioTracks','getTextTracks','getQualities','getTimeline','getDisplayState'].map(name=>player[name]());
  await manager.open(source('native','b'));
  for(const gate of waits)gate.reject(Error('obsolete provider'));
  assert.deepEqual(await Promise.all(pending),[[],[],[],[],{buffered:[],seekable:[]},{fullscreen:null,pictureInPicture:null}]);
  await manager.destroy();
});


test('stream preparation is opt-in and factory callbacks distinguish independent speculative media',async()=>{
  const {container}=fakeDom(),calls=[];
  const createFactories=({source,prepared,video})=>{
    calls.push([source.kind,prepared,video]);
    return {[source.kind]:()=>({
      provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){}}
    })};
  };
  const ordinary=createBrowserSessionOpener(container,{createFactories});
  for(const kind of ['hls','shaka'])await assert.rejects(ordinary.prepare(source(kind,'stream'),new AbortController().signal),{name:'UnsupportedOperationError'});
  for(const prepareKinds of [null,'hls',['youtube'],['vimeo'],['custom']])assert.throws(()=>createBrowserSessionOpener(container,{prepareKinds}),TypeError);
  const kinds=['native','hls','shaka'];
  const opener=createBrowserSessionOpener(container,{createFactories,prepareKinds:kinds});
  kinds.length=0;
  for(const kind of ['hls','shaka']){
    const first=await opener(source(kind,'first'),new AbortController().signal);
    const prepared=await opener.prepare(source(kind,'next'),new AbortController().signal);
    assert.equal(prepared.surface.hidden,true);assert.equal(prepared.surface.inert,true);
    assert.equal(prepared.video.autoplay,false);assert.equal(prepared.video.paused,true);
    assert.notEqual(first.video,prepared.video);
    assert.deepEqual(calls.slice(-2).map(([name,flag])=>[name,flag]),[[kind,false],[kind,true]]);
    await first.destroy();prepared.activate();prepared.activate();
    assert.equal(prepared.surface.hidden,false);assert.equal(prepared.surface.inert,false);
    await prepared.destroy();
  }
  assert.deepEqual(container.children,[]);
});

test('readiness verification applies only to preparation and cancellation releases its owned session',async()=>{
  const {container,log}=fakeDom(),hold=deferred();let verified=0;
  const opener=createBrowserSessionOpener(container,{
    prepareKinds:['shaka'],
    createFactories:()=>({shaka:()=>({
      provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){}},
      dispose(){log.push('dispose:shaka')}
    })}),
    async verifyPrepared(session,signal){
      verified++;assert.equal(session.source.kind,'shaka');assert.equal(signal.aborted,false);
      await hold.promise;
    }
  });
  const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
  await manager.open(source('shaka','first'));assert.equal(verified,0);
  const pending=manager.prepare(source('shaka','next')),failure=assert.rejects(pending,{name:'AbortError'});
  await flush();assert.equal(verified,1);assert.equal(manager.preparedSource,null);
  assert.equal(container.children.length,2);
  const clearing=manager.clearPrepared();
  hold.resolve();await failure;await clearing;
  assert.equal(container.children.length,1);assert.equal(manager.source.src,'first');
  assert.equal(log.filter(x=>x==='dispose:shaka').length,1);
  await manager.destroy();assert.equal(container.children.length,0);
});

test('a late fatal error in a prepared stream releases it before ordinary opening',async()=>{
  const {container}=fakeDom(),entries=[],reports=[],log=[];
  const opener=createBrowserSessionOpener(container,{
    prepareKinds:['hls'],
    createFactories({source,prepared,video}){
      const entry={source,prepared,video,errors:new Set()};
      entries.push(entry);log.push('open:'+source.src+':'+prepared);
      return {hls:()=>({
        provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){},
          subscribeErrors(fn){entry.errors.add(fn);return()=>entry.errors.delete(fn)}},
        dispose(){log.push('close:'+source.src+':'+prepared)}
      })};
    }
  });
  const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare,onError:error=>reports.push(error)});
  await manager.open(source('hls','a'));await manager.prepare(source('hls','b'));
  const active=manager.player,revision=active.sourceRevision;
  const received=[];active.subscribeErrors(error=>received.push(error));
  const emit=(entry,fatal)=>{for(const fn of [...entry.errors])fn({provider:'hls',code:'network',message:'failed',fatal})};
  emit(entries[1],false);emit(entries[1],true);assert.deepEqual(received,[]);
  assert.equal(manager.player.sourceRevision,revision);
  await manager.open(source('hls','b'));
  assert.equal(manager.source.src,'b');assert.equal(manager.preparedSource,null);
  assert.equal(reports.length,1);assert.ok(reports[0] instanceof PreparedVideoSourceUnavailableError);
  assert.deepEqual(log,['open:a:false','open:b:true','close:a:false','close:b:true','open:b:false']);
  assert.equal(entries[1].errors.size,0);assert.equal(container.children.length,1);
  assert.equal(container.children[0].children[0],entries[2].video);
  emit(entries[2],true);assert.equal(received.length,1);
  await manager.destroy();assert.equal(container.children.length,0);
});

test('a healthy staged stream releases its speculative error observer at activation',async()=>{
  const {container}=fakeDom(),entries=[];
  const opener=createBrowserSessionOpener(container,{prepareKinds:['shaka'],createFactories({source}){
    const errors=new Set();entries.push(errors);
    return {[source.kind]:()=>({provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){},
      subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)}}})};
  }});
  const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
  await manager.prepare(source('shaka','b'));assert.equal(entries[0].size,1);
  for(const fn of [...entries[0]])fn({provider:'shaka',code:'retry',message:'retry',fatal:false});
  await manager.open(source('shaka','b'));
  assert.equal(entries.length,1);assert.equal(entries[0].size,1);
  assert.equal(container.children[0].hidden,false);assert.equal(container.children[0].inert,false);
  await manager.destroy();assert.equal(entries[0].size,0);
});

test('cold fallback is forbidden when unusable preparation cleanup fails',async()=>{
  const log=[],manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource(request){
      const entry=resources(request,log,{dispose:()=>{throw Error('cleanup failed')}});
      return {...entry.session,activate(){throw new PreparedVideoSourceUnavailableError()}};
    }
  });
  await manager.prepare(source('hls','b'));
  await assert.rejects(manager.open(source('hls','b')),VideoSessionCleanupError);
  assert.deepEqual(log,['close:b']);
  await assert.rejects(manager.open(source('hls','c')),/requires replacement/);
  await manager.destroy();
});

test('failed verification is cleaned up without affecting the active source',async()=>{
  const {container}=fakeDom(),log=[];
  const opener=createBrowserSessionOpener(container,{
    prepareKinds:['hls'],createFactories:({source})=>({[source.kind]:()=>({
      provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){}},
      dispose(){log.push(source.src)}
    })}),
    verifyPrepared(){throw Error('metadata timeout')}
  });
  const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare});
  await manager.open(source('hls','a'));
  await assert.rejects(manager.prepare(source('hls','b')),/metadata timeout/);
  assert.equal(manager.source.src,'a');assert.equal(manager.preparedSource,null);assert.equal(container.children.length,1);
  await manager.open(source('hls','b'));assert.deepEqual(log,['b','a']);
  await manager.destroy();
});


test('prepared browser media is checked again after verification and immediately before activation',async()=>{
  for(const phase of ['verification','activation']){
    const {container}=fakeDom();
    let video;
    const opener=createBrowserSessionOpener(container,{
      prepareKinds:['native','hls'],
      createFactories({source,video:element}){
        video=element;
        return {[source.kind]:()=>({provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){}}})};
      },
      verifyPrepared(){if(phase==='verification')video.paused=false}
    });
    if(phase==='verification'){
      await assert.rejects(opener.prepare(source('hls','a'),new AbortController().signal),PreparedVideoSourceUnavailableError);
      assert.deepEqual(container.children,[]);
      assert.equal(video.paused,true);
    }else{
      const prepared=await opener.prepare(source('hls','a'),new AbortController().signal);
      video.error={code:3,message:'decode error'};
      assert.throws(()=>prepared.activate(),PreparedVideoSourceUnavailableError);
      assert.equal(prepared.surface.hidden,true);
      await prepared.destroy();assert.deepEqual(container.children,[]);
    }
  }
  const {container}=fakeDom();
  assert.throws(()=>createBrowserSessionOpener(container,{verifyPrepared:1}),TypeError);
});

test('a cleanup error while discarding a prepared failure also prohibits further preparation',async()=>{
  const log=[],manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource(request){
      const entry=resources(request,log,{dispose:()=>{throw Error('uncertain release')}});
      return {...entry.session,activate(){throw new PreparedVideoSourceUnavailableError()}};
    },onError:()=>{}
  });
  await manager.prepare(source('hls','next'));
  await assert.rejects(manager.open(source('hls','next')),VideoSessionCleanupError);
  assert.deepEqual(log,['close:next']);
  await assert.rejects(manager.prepare(source('hls','other')),/requires replacement/);
  await manager.destroy();
});


test('a host disposing the manager from a speculative failure observer prevents cold opening',async()=>{
  const log=[];let closing;
  const manager=createVideoSessionManager({
    openSource(request){log.push('open:'+request.src);return resources(request,log).session},
    prepareSource(request){
      const entry=resources(request,log);
      return {...entry.session,activate(){throw new PreparedVideoSourceUnavailableError()}};
    },
    onError(error){if(error instanceof PreparedVideoSourceUnavailableError)closing=manager.destroy()}
  });
  await manager.prepare(source('hls','next'));
  await assert.rejects(manager.open(source('hls','next')),{name:'AbortError'});
  await closing;
  assert.deepEqual(log,['close:next']);
});

test('browser close refused during plugin setup preserves the entire owned surface and can be retried',async()=>{
  for(const prepared of [false,true]){
    const {container,log}=fakeDom(),unrelated={};container.append(unrelated);
    const errors=new Set();let disposals=0,commands=0,blocked;
    const opener=createBrowserSessionOpener(container,{createFactories:()=>({
      native:()=>({
        provider:{getState:()=>({paused:false}),subscribe:()=>()=>{},
          subscribeErrors(fn){errors.add(fn);return()=>errors.delete(fn)},
          play(){commands++},pause(){},loadSource(){},destroy(){log.push('destroy:player')}},
        dispose(){disposals++}
      })
    })});
    const staged=await (prepared?opener.prepare:opener)(source('native','a'),new AbortController().signal);
    staged.video.src='movie.mp4';
    if(!prepared)staged.video.paused=false;
    const before=log.slice(),initialObserverCount=errors.size;
    staged.player.use({id:'invalid-close',setup(){blocked=staged.destroy()}});
    await assert.rejects(blocked,/during plugin setup/);
    assert.equal(staged.player.destroyed,false);
    assert.deepEqual(container.children,[unrelated,staged.surface]);
    assert.deepEqual(staged.surface.children,[staged.video]);
    assert.equal(staged.video.src,'movie.mp4');
    assert.equal(staged.video.paused,prepared);
    assert.equal(staged.surface.hidden,prepared);
    assert.equal(staged.surface.inert,prepared);
    assert.equal(errors.size,initialObserverCount);
    assert.equal(disposals,0);
    assert.deepEqual(log,before);
    if(prepared)staged.activate();
    await staged.player.play();assert.equal(commands,1);
    let nested;
    staged.player.use({id:'reenter-close',setup({onCleanup}){onCleanup(()=>{nested=staged.destroy()})}});
    const closing=staged.destroy();
    assert.notEqual(closing,blocked);assert.equal(nested,closing);
    assert.equal(staged.player.destroyed,true);assert.equal(staged.destroy(),closing);
    await closing;
    assert.equal(disposals,1);assert.equal(errors.size,0);
    assert.equal(staged.video.src,'');assert.equal(staged.video.paused,true);
    assert.deepEqual(container.children,[unrelated]);
  }
});

test('destroyed speculative players cannot be accepted by verification or activated later',async()=>{
  for(const phase of ['verification','activation']){
    const {container}=fakeDom(),log=[];
    const opener=createBrowserSessionOpener(container,{
      createFactories:()=>({native:()=>({
        provider:{getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){}},
        dispose(){log.push('dispose')}
      })}),
      verifyPrepared(session){if(phase==='verification')session.player.destroy()}
    });
    if(phase==='verification'){
      await assert.rejects(opener.prepare(source('native','a'),new AbortController().signal),PreparedVideoSourceUnavailableError);
    }else{
      const prepared=await opener.prepare(source('native','a'),new AbortController().signal);
      prepared.player.destroy();
      assert.throws(()=>prepared.activate(),PreparedVideoSourceUnavailableError);
      assert.equal(prepared.surface.hidden,true);
      assert.equal(prepared.surface.inert,true);
      await prepared.destroy();
    }
    assert.deepEqual(container.children,[]);
    assert.deepEqual(log,['dispose']);
  }
});

test('fatal errors observed during source registration reject the candidate without publishing it',async()=>{
  for(const prepared of [false,true]){
    const log=[],entries=[],forwarded=[],observed=[];
    const create=(request,staged=false)=>{
      log.push((staged?'prepare:':'open:')+request.src);
      const stateListeners=new Set(),errorListeners=new Set();
      const error={provider:'test',code:'network',message:'candidate failed',fatal:true};
      const player=createVideoPlayer({
        getState:()=>({duration:100,paused:true}),play(){log.push('play:'+request.src)},pause(){},
        subscribe(fn){stateListeners.add(fn);return()=>stateListeners.delete(fn)},
        subscribeErrors(fn){
          errorListeners.add(fn);
          // This is a synchronous provider notification at registration,
          // not a separately fabricated error after the load returns.
          if(request.src==='bad')fn(error);
          return()=>errorListeners.delete(fn);
        }
      });
      const entry={player,stateListeners,errorListeners};entries.push(entry);
      return {source:request,player,activate(){log.push('activate:'+request.src)},
        async destroy(){player.destroy();log.push('close:'+request.src)}};
    };
    const manager=createVideoSessionManager({openSource:request=>create(request),prepareSource:request=>create(request,true)});
    const player=manager.player;
    player.subscribe(()=>{observed.push(manager.source?.src??null)});
    player.subscribeErrors(error=>forwarded.push(error));
    await manager.open(source('native','a'));
    if(prepared)await manager.prepare(source('native','bad'));
    await assert.rejects(manager.open(source('native','bad')),error=>{
      assert.equal(error.message,'candidate failed');
      assert.deepEqual(error.cause,{provider:'test',code:'network',message:'candidate failed',fatal:true});
      return true;
    });
    assert.equal(manager.source,null);
    assert.equal(manager.preparationReserved,false);
    assert.equal(entries[1].player.destroyed,true);
    assert.equal(entries[1].stateListeners.size+entries[1].errorListeners.size,0);
    assert.equal(log.filter(value=>value==='close:bad').length,1);
    assert.equal(log.filter(value=>value==='open:bad').length,prepared?0:1);
    assert.equal(observed.includes('bad'),false);
    assert.deepEqual(forwarded,[]);
    await manager.open(source('native','c'));
    assert.equal(manager.source.src,'c');assert.equal(entries[2].player.destroyed,false);
    await manager.destroy();
  }
});

test('nonfatal registration errors do not prevent acceptance and runtime fatal events remain observable',async()=>{
  const forwarded=[],listeners=new Set();
  const warning={provider:'test',code:'retry',message:'retrying',fatal:false};
  const manager=createVideoSessionManager({openSource(request){
    const player=createVideoPlayer({getState:()=>({duration:10}),subscribe:()=>()=>{},
      play(){},pause(){},subscribeErrors(fn){listeners.add(fn);fn(warning);return()=>listeners.delete(fn)}});
    return {source:request,player,async destroy(){player.destroy()}};
  }});
  manager.player.subscribeErrors(error=>forwarded.push(error));
  await manager.open(source('native','a'));assert.equal(manager.source.src,'a');
  const fatal={...warning,code:'failed',message:'runtime failure',fatal:true};
  for(const fn of listeners)fn(fatal);
  assert.deepEqual(forwarded,[fatal]);
  await manager.destroy();assert.equal(listeners.size,0);
});

test('a provider that destroys its controller during registration cannot become the active session',async()=>{
  const log=[];
  const manager=createVideoSessionManager({openSource(request){
    const player=createVideoPlayer({getState:()=>({}),play(){},pause(){},
      subscribe(){player.destroy();return()=>log.push('unsubscribe')}});
    return {source:request,player,async destroy(){player.destroy();log.push('dispose')}};
  }});
  await assert.rejects(manager.open(source('native','a')),/destroyed during registration/);
  assert.equal(manager.source,null);
  assert.deepEqual(log,['unsubscribe','dispose']);
  await manager.destroy();
});

test('conditional preparation cleanup addresses one reservation even for an identical replacement source',async()=>{
  const log=[],manager=createVideoSessionManager({
    openSource:request=>resources(request,log).session,
    prepareSource:request=>stagedResources(request,log).session
  });
  const request=source('native','next');
  assert.equal(manager.preparationId,null);
  const first=manager.prepare(request),id=manager.preparationId;
  assert.equal(typeof id,'symbol');assert.equal(manager.preparationReserved,true);
  await first;assert.equal(manager.preparationId,id);
  await manager.clearPrepared(Symbol('unrelated'));
  assert.equal(manager.preparationId,id);assert.equal(manager.preparedSource.src,'next');
  const clearing=manager.clearPrepared(id);
  assert.equal(manager.preparationId,id);assert.equal(manager.clearPrepared(id),clearing);
  await clearing;assert.equal(manager.preparationId,null);
  await manager.prepare(request);const replacement=manager.preparationId;
  assert.notEqual(replacement,id);
  await manager.clearPrepared(id);
  assert.equal(manager.preparationId,replacement);assert.equal(manager.preparedSource.src,'next');
  await assert.rejects(manager.clearPrepared(null),TypeError);
  await manager.open(request);
  assert.equal(manager.preparationId,null);assert.equal(manager.source.src,'next');
  await manager.destroy();
});

for(const mode of ['fatal','nonfatal','cleanup','registration','activation']){
  test('browser preparation handoff '+mode+' keeps the pre-activation boundary',async()=>{
    const {container}=fakeDom(),entries=[],log=[],reports=[],runtime=[];
    const failure={provider:'test',code:'network',message:'prepared handoff error',fatal:mode!=='nonfatal'};
    const opener=createBrowserSessionOpener(container,{createFactories({source,prepared,surface}){
      const entry={prepared,surface,errors:new Set(),registrations:0};entries.push(entry);
      log.push('open:'+source.src+':'+prepared);
      return {native:()=>({
        provider:{getState:()=>({duration:100,paused:true}),subscribe:()=>()=>{},play(){},pause(){},loadSource(){},
          subscribeErrors(fn){
            const registration=++entry.registrations;
            if(prepared&&registration===2&&mode==='registration')throw Error('registration failed');
            entry.errors.add(fn);
            // Browser preparation already owns a speculative subscription.
            // A provider can synchronously replay its fatal error when the
            // manager installs the handoff subscription before activation.
            if(prepared&&registration===2&&mode!=='activation'){
              assert.equal(surface.hidden,true);assert.equal(surface.inert,true);
              fn(failure);
            }
            return ()=>{
              entry.errors.delete(fn);
              // Once activation is entered, do not infer that a cold open is
              // safe from an ordinary fatal error during its side effects.
              if(prepared&&registration===1&&mode==='activation'){
                for(const notify of [...entry.errors])notify(failure);
              }
            };
          }},
        dispose(){
          log.push('close:'+source.src+':'+prepared);
          if(prepared&&mode==='cleanup')throw Error('cleanup failed');
        }
      })};
    }});
    const manager=createVideoSessionManager({openSource:opener,prepareSource:opener.prepare,onError:error=>reports.push(error)});
    manager.player.subscribeErrors(error=>runtime.push(error));
    try{
      await manager.open(source('native','first'));
      assert.equal(await manager.prepare(source('native','candidate')),true);
      assert.equal(entries[1].surface.hidden,true);
      if(mode==='fatal'||mode==='nonfatal'){
        await manager.open(source('native','candidate'));
        assert.equal(manager.source?.src,'candidate');
        assert.equal(entries.length,mode==='fatal'?3:2);
        assert.deepEqual(log,mode==='fatal'?
          ['open:first:false','open:candidate:true','close:first:false','close:candidate:true','open:candidate:false']:
          ['open:first:false','open:candidate:true','close:first:false']);
        if(mode==='fatal'){
          assert.ok(reports[0] instanceof PreparedVideoSourceUnavailableError);
          assert.deepEqual(reports[0].cause,failure);
          assert.equal(reports.length,1);
          assert.equal(entries[1].surface.hidden,true);
          assert.equal(entries[1].errors.size,0);
        }else assert.deepEqual(reports,[]);
        assert.equal(entries.at(-1).errors.size,1);
        assert.deepEqual(container.children,[entries.at(-1).surface]);
        assert.equal(entries.at(-1).surface.hidden,false);
        assert.equal(entries.at(-1).surface.inert,false);
      }else{
        await assert.rejects(manager.open(source('native','candidate')),error=>{
          if(mode==='cleanup'){
            assert.ok(error instanceof VideoSessionCleanupError);
            assert.ok(error.errors[0] instanceof PreparedVideoSourceUnavailableError);
            assert.deepEqual(error.errors[0].cause,failure);
          }else assert.equal(error.message,mode==='activation'?failure.message:'registration failed');
          return true;
        });
        assert.equal(manager.source,null);
        assert.equal(entries.length,2);
        assert.equal(entries[1].errors.size,0);
        assert.equal(container.children.length,0);
        assert.deepEqual(log,['open:first:false','open:candidate:true','close:first:false','close:candidate:true']);
        assert.deepEqual(reports,[]);
        if(mode==='cleanup')await assert.rejects(manager.open(source('native','other')),/requires replacement/);
      }
      assert.equal(manager.preparationReserved,false);
      assert.deepEqual(runtime,[]);
    }finally{await manager.destroy()}
    assert.equal(entries.every(entry=>entry.errors.size===0),true);
    assert.equal(container.children.length,0);
  });
}
