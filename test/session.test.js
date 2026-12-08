import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,SourceCommandInProgressError} from '../src/index.js';
import {createVideoSessionManager,createBrowserSessionOpener,NoVideoSourceError,VideoSessionCleanupError} from '../src/session.js';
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
