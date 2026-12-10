import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createPlaylistPreload} from '../src/plugins/preload.js';
import {createStitchedTimeline,createStitchedContentCoordinates} from '../src/ads/ssai.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<120;i++)await Promise.resolve()}
const items=['a','b','c'].map(id=>({id,title:'Item '+id,source:{kind:'native',src:id}}));
function fixture({hold,volumeGate,onAbort,playlistItems=items,fail=false,repeat=false,options={}}={}){
  const sessions=[],calls=[],errors=[],prepared=[];
  function make(source,staged){
    let state={duration:100,currentTime:0,paused:true,ended:false,live:false,loading:false,seeking:false};
    let reader=null;
    const listeners=new Set();
    const emit=()=>{for(const fn of [...listeners])fn()};
    const player=createVideoPlayer({
      getState:()=>reader?reader():state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
      play(){state={...state,paused:false};calls.push('play:'+source.src);emit()},pause(){},
      ...(volumeGate?{setVolume:()=>volumeGate.promise}:{})
    });
    const session={source,player,activate(){calls.push('activate:'+source.src)},
      async destroy(){player.destroy();calls.push('close:'+source.src)}};
    sessions.push({source,staged,session,update(patch){state={...state,...patch};emit()},reader(fn){reader=fn;emit()}});
    return session;
  }
  const manager=createVideoSessionManager({
    openSource(source){calls.push('open:'+source.src);return make(source,false)},
    async prepareSource(source,signal){
      calls.push('prepare:'+source.src);
      if(onAbort)signal.addEventListener('abort',onAbort,{once:true});
      if(hold)await hold.promise;
      if(fail)throw Error('prepare failed');
      return make(source,true);
    }
  });
  const playlist=createVideoPlaylist(manager.player,playlistItems,{repeat});
  const preload=createPlaylistPreload(manager,playlist,{leadSeconds:10,shouldPrepare:()=>true,
    onError:error=>errors.push(error),onPrepared:value=>prepared.push(value),...options});
  const current=()=>sessions.filter(entry=>!entry.session.player.destroyed&&!entry.staged).at(-1)??sessions.findLast(entry=>!entry.session.player.destroyed);
  return {manager,playlist,preload,calls,errors,prepared,sessions,current,
    async destroy(){playlist.destroy();await manager.destroy()}};
}

test('near-end observations prepare the next item once and matching navigation adopts it',async()=>{
  const f=fixture();f.manager.player.use(f.preload.plugin);
  await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:89});await flush();assert.deepEqual(f.calls,['open:a','play:a']);
  f.current().update({currentTime:90});await flush();
  assert.equal(f.preload.getState().phase,'prepared');assert.equal(f.preload.getState().nextItemId,'b');
  assert.equal(f.manager.preparedSource.src,'b');assert.equal(f.prepared[0].remainingSeconds,10);
  f.current().update({currentTime:95});await flush();assert.equal(f.calls.filter(x=>x==='prepare:b').length,1);
  await f.playlist.next();await flush();
  assert.deepEqual(f.calls,['open:a','play:a','prepare:b','close:a','activate:b']);
  assert.equal(f.manager.preparedSource,null);assert.equal(f.preload.getState().phase,'idle');
  assert.equal(f.playlist.getState().current.id,'b');await f.destroy();
});

test('policy, playback state and host gate prevent speculative network work',async()=>{
  let blocked=false,allowed=false,checks=0;
  const f=fixture({options:{blocked:()=>blocked,shouldPrepare(){checks++;return allowed}}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next();await flush();
  f.current().update({currentTime:95});await flush();assert.equal(checks,0);
  for(const patch of [{paused:false,live:true},{live:null},{live:false,seeking:true},{seeking:false,loading:true},{loading:false,ended:true},{ended:false,paused:true}]){
    f.current().update(patch);await flush();
  }
  assert.equal(checks,0);
  blocked=true;f.current().update({paused:false});await flush();assert.equal(checks,0);
  blocked=false;f.preload.refresh();await flush();assert.equal(checks,1);
  assert.equal(f.manager.preparationReserved,false);assert.equal(f.calls.some(x=>x.startsWith('prepare:')),false);
  allowed=true;f.preload.refresh();await flush();assert.equal(f.manager.preparedSource.src,'b');
  assert.equal(f.calls.filter(x=>x.startsWith('prepare:')).length,1);
  await f.destroy();
});

test('a late read from an obsolete selection cannot initiate preparation',async()=>{
  const f=fixture(),held=deferred();
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().reader(()=>held.promise);await flush();
  await f.playlist.select(2,{play:true});await flush();
  held.resolve({duration:100,currentTime:99,paused:false,ended:false,live:false});await flush();
  assert.equal(f.calls.some(x=>x.startsWith('prepare:')),false);
  assert.equal(f.preload.getState().nextItemId,null);await f.destroy();
});

test('cancel aborts a pending preparation, waits for disposal and suppresses further attempts',async()=>{
  const hold=deferred(),f=fixture({hold});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.preload.getState().phase,'preparing');
  const clearing=f.preload.cancel();hold.resolve();await clearing;await flush();
  assert.equal(f.preload.getState().phase,'idle');assert.equal(f.manager.preparedSource,null);
  assert.deepEqual(f.calls,['open:a','play:a','prepare:b','close:b']);
  f.current().update({currentTime:98});await flush();assert.equal(f.calls.filter(x=>x==='prepare:b').length,1);
  await f.destroy();
});

test('a failed speculative open is reported once and ordinary navigation remains usable',async()=>{
  const f=fixture({fail:true});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.preload.getState().phase,'failed');assert.equal(f.errors[0].message,'prepare failed');
  f.current().update({currentTime:97});await flush();assert.equal(f.calls.filter(x=>x==='prepare:b').length,1);
  await f.playlist.next();assert.equal(f.manager.source.src,'b');await f.destroy();
});

test('manual selection of a different item discards the prepared candidate, repeat wraps only when enabled',async()=>{
  const f=fixture({repeat:true});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();assert.equal(f.manager.preparedSource.src,'b');
  await f.playlist.select(2,{play:true});await flush();
  assert.ok(f.calls.indexOf('close:b')<f.calls.indexOf('open:c'));
  f.current().update({currentTime:95});await flush();assert.equal(f.manager.preparedSource.src,'a');
  await f.destroy();
});

test('uninstall releases the owned slot and obsolete callbacks cannot initiate new work',async()=>{
  const f=fixture(),off=f.manager.player.use(f.preload.plugin);
  await f.playlist.next({play:true});await flush();f.current().update({currentTime:95});await flush();
  off();await f.manager.clearPrepared();await flush();
  assert.equal(f.preload.getState().phase,'disposed');assert.equal(f.manager.preparedSource,null);
  f.current().update({currentTime:98});await flush();assert.equal(f.calls.filter(x=>x==='prepare:b').length,1);
  assert.throws(()=>f.manager.player.use(f.preload.plugin),/cannot be reinstalled/);
  await f.destroy();
});

test('configuration and classifier output validation do not issue preparation',async()=>{
  const f=fixture({options:{shouldPrepare:()=>undefined}});
  assert.throws(()=>createPlaylistPreload(null,f.playlist,{}),TypeError);
  assert.throws(()=>createPlaylistPreload(f.manager,f.playlist,{leadSeconds:0,shouldPrepare:()=>true}),RangeError);
  assert.throws(()=>createPlaylistPreload(f.manager,f.playlist,{leadSeconds:10}),TypeError);
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.preload.getState().phase,'failed');assert.match(f.errors[0].message,/boolean/);
  assert.equal(f.calls.some(x=>x.startsWith('prepare:')),false);await f.destroy();
});


test('a rejected source switch releases the old preparation after source admission ends',async()=>{
  const volumeGate=deferred(),f=fixture({volumeGate});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();assert.equal(f.manager.preparedSource.src,'b');
  const volume=f.manager.player.setVolume(.5);
  await assert.rejects(f.manager.open({kind:'native',src:'c'}),{name:'SourceCommandInProgressError'});
  await flush();assert.equal(f.manager.preparedSource,null);
  assert.equal(f.manager.source.src,'a');assert.ok(f.calls.includes('close:b'));
  volumeGate.resolve();await volume;
  f.current().update({currentTime:98});await flush();
  assert.equal(f.calls.filter(x=>x==='prepare:b').length,1);
  await f.destroy();
});

test('unmanaged source observations cannot prepare the next item of an obsolete playlist selection',async()=>{
  const f=fixture();
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  await f.manager.open({kind:'native',src:'external'});await f.manager.player.play();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.calls.some(x=>x.startsWith('prepare:')),false);
  await f.destroy();
});

test('matching navigation waits for pending preparation rather than cancelling it',async()=>{
  const hold=deferred(),f=fixture({hold});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  const next=f.playlist.next();await flush();
  hold.resolve();await next;await flush();
  assert.deepEqual(f.calls,['open:a','play:a','prepare:b','close:a','activate:b']);
  assert.equal(f.prepared.length,0); // Old-source completion is not published.
  assert.equal(f.manager.preparedSource,null);
  await f.destroy();
});

test('observer errors are reported without destroying a successfully prepared session',async()=>{
  const errors=[],f=fixture({options:{onPrepared:()=>Promise.reject(Error('observer failed')),onError(error){errors.push(error);throw Error('report failed')}}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.manager.preparedSource.src,'b');assert.equal(errors[0].message,'observer failed');
  assert.equal(f.preload.getState().phase,'prepared');
  await f.playlist.next();await f.destroy();
});

test('the preload controller refuses another player or an already occupied preparation slot',async()=>{
  const f=fixture(),other=fixture();
  assert.throws(()=>other.manager.player.use(f.preload.plugin),/different player/);
  await f.manager.prepare({kind:'native',src:'external'});
  assert.throws(()=>f.manager.player.use(f.preload.plugin),/empty preparation slot/);
  await f.manager.clearPrepared();
  const off=f.manager.player.use(f.preload.plugin);off();
  await f.destroy();await other.destroy();
});


test('installation rejects a pending external preparation, not just an accepted candidate',async()=>{
  const hold=deferred(),f=fixture({hold});
  const preparing=f.manager.prepare({kind:'native',src:'external'});
  await flush();assert.equal(f.manager.preparationReserved,true);
  assert.equal(f.manager.preparedSource,null);
  assert.throws(()=>f.manager.player.use(f.preload.plugin),/empty preparation slot/);
  hold.resolve();await preparing;await f.manager.clearPrepared();
  assert.equal(f.manager.preparationReserved,false);
  const off=f.manager.player.use(f.preload.plugin);off();
  await f.destroy();
});

test('reentrant cancellation during abort dispatch returns the same terminal cleanup promise',async()=>{
  const hold=deferred();let nested;
  const f=fixture({hold,onAbort(){nested=f.preload.cancel()}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  const clearing=f.preload.cancel();
  assert.equal(nested,clearing);
  assert.equal(f.manager.preparationReserved,true);
  hold.resolve();await clearing;await flush();
  assert.equal(f.manager.preparationReserved,false);
  assert.equal(f.preload.getState().phase,'idle');
  await f.destroy();
});

test('identical source descriptors do not allocate another engine for a next-item no-op',async()=>{
  const f=fixture({playlistItems:[items[0],{...items[1],source:items[0].source}]});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.preload.getState().phase,'skipped');
  assert.equal(f.manager.preparationReserved,false);
  assert.deepEqual(f.calls,['open:a','play:a']);
  await f.destroy();
});

test('a policy that reenters cancellation cannot admit a speculative source',async()=>{
  const f=fixture({options:{shouldPrepare(){void f.preload.cancel();return true}}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  assert.equal(f.manager.preparationReserved,false);
  assert.deepEqual(f.calls,['open:a','play:a']);
  await f.destroy();
});

test('a late external reservation is not adopted as owned work',async()=>{
  const f=fixture();f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  // Defensive behavior if a host violates the exclusive-slot contract.
  await f.manager.prepare({kind:'native',src:'external'});
  f.current().update({currentTime:95});await flush();
  assert.equal(f.preload.getState().phase,'skipped');
  await f.preload.cancel();
  assert.equal(f.manager.preparedSource.src,'external');
  await f.destroy();
});

function stitched(player,postStart=90){
  return createStitchedContentCoordinates(player,createStitchedTimeline(100,[
    {id:'mid',start:40,end:50},{id:'post',start:postStart,end:100}
  ]));
}

test('stitched preload uses content remaining time and ignores midroll, postroll and unmatched duration',async()=>{
  let mapping=null;const contexts=[];
  const f=fixture({options:{leadSeconds:3,coordinates:()=>mapping,shouldPrepare(ctx){contexts.push(ctx);return true}}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  mapping=stitched(f.manager.player);
  for(const patch of [{currentTime:45},{currentTime:95},{currentTime:87,duration:99},{currentTime:86,duration:100}]){
    f.current().update(patch);await flush();
    assert.equal(f.manager.preparationReserved,false);
  }
  assert.deepEqual(contexts,[]);
  f.current().update({currentTime:87});await flush();
  assert.equal(f.manager.preparedSource.src,'b');
  assert.equal(contexts.length,1);
  assert.equal(contexts[0].duration,80);
  assert.equal(contexts[0].position,77);
  assert.equal(contexts[0].remainingSeconds,3);
  assert.equal(f.prepared[0],contexts[0]);
  await f.playlist.next();await flush();
  assert.deepEqual(f.calls,['open:a','play:a','prepare:b','close:a','activate:b']);
  await f.destroy();
});

test('missing or stale mapping never falls back to stream coordinates',async()=>{
  let mapping=null;
  const f=fixture({options:{leadSeconds:10,coordinates:()=>mapping}});
  mapping=stitched(f.manager.player); // Bound before the first source is adopted.
  assert.throws(()=>createPlaylistPreload(f.manager,f.playlist,{leadSeconds:10,shouldPrepare:()=>true,coordinates:null}),TypeError);
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:96});await flush();
  assert.equal(f.manager.preparationReserved,false);
  mapping=null;f.preload.refresh();await flush();
  assert.equal(f.manager.preparationReserved,false);
  mapping=stitched(f.manager.player,99);f.preload.refresh();await flush();
  assert.equal(f.manager.preparedSource.src,'b');
  await f.destroy();
});

test('a replaced mapping detaches an unresolved observation and admits the new content position',async()=>{
  let mapping=null;const hold=deferred(),f=fixture({options:{leadSeconds:3,coordinates:()=>mapping}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  mapping=stitched(f.manager.player);
  f.current().reader(()=>hold.promise);await flush();
  f.current().update({currentTime:93});f.current().reader(null);await flush();
  assert.equal(f.manager.preparationReserved,false);
  mapping=stitched(f.manager.player,95);f.preload.refresh();await flush();
  assert.equal(f.manager.preparedSource.src,'b');
  assert.equal(f.prepared[0].remainingSeconds,2);
  hold.resolve({duration:100,currentTime:89,paused:false,ended:false,live:false});await flush();
  assert.equal(f.prepared.length,1);
  assert.equal(f.calls.filter(x=>x==='prepare:b').length,1);
  await f.destroy();
});

test('a policy cannot admit speculation after replacing the authoritative mapping',async()=>{
  let mapping=null,checks=0;
  const f=fixture({options:{leadSeconds:3,coordinates:()=>mapping,
    shouldPrepare(){if(++checks===1)mapping=null;return true}}});
  f.manager.player.use(f.preload.plugin);await f.playlist.next({play:true});await flush();
  mapping=stitched(f.manager.player);
  f.current().update({currentTime:88});await flush();
  assert.equal(checks,1);
  assert.equal(f.manager.preparationReserved,false);
  assert.deepEqual(f.calls,['open:a','play:a']);
  mapping=stitched(f.manager.player);f.preload.refresh();await flush();
  assert.equal(checks,2);
  assert.equal(f.manager.preparedSource.src,'b');
  await f.destroy();
});

test('preload cancellation or removal cannot clear a manually replaced reservation, even with the same source',async()=>{
  for(const action of ['cancel','remove','refresh']){
    const f=fixture(),off=f.manager.player.use(f.preload.plugin);
    await f.playlist.next({play:true});await flush();
    f.current().update({currentTime:95});await flush();
    const old=f.manager.preparationId;
    assert.equal(f.preload.getState().phase,'prepared');
    await f.manager.clearPrepared(old);
    await f.manager.prepare({kind:'native',src:'b'});
    const replacement=f.manager.preparationId;
    assert.notEqual(replacement,old);
    assert.equal(f.preload.getState().phase,'idle');
    if(action==='cancel')await f.preload.cancel();
    else if(action==='remove')off();
    else {f.preload.refresh();await flush();await f.preload.cancel()}
    await flush();
    assert.equal(f.manager.preparationId,replacement);
    assert.equal(f.manager.preparedSource.src,'b');
    assert.equal(f.calls.filter(x=>x==='close:b').length,1);
    assert.equal(f.prepared.length,1);
    await f.manager.clearPrepared(replacement);
    assert.equal(f.calls.filter(x=>x==='close:b').length,2);
    await f.destroy();
  }
});

test('obsolete preload ownership cannot clear an unrelated pending reservation',async()=>{
  const f=fixture();
  f.manager.player.use(f.preload.plugin);
  await f.playlist.next({play:true});await flush();
  f.current().update({currentTime:95});await flush();
  await f.manager.clearPrepared();
  const external=f.manager.prepare({kind:'native',src:'external'});
  const replacement=f.manager.preparationId;
  await f.preload.cancel();
  await external;
  assert.equal(f.manager.preparationId,replacement);
  assert.equal(f.manager.preparedSource.src,'external');
  assert.equal(f.prepared.length,1);
  assert.equal(f.calls.includes('close:external'),false);
  await f.destroy();
});

for(const [name,patch] of [['pause',{paused:true}],['seek',{seeking:true}],['end',{ended:true}],['rewind',{currentTime:20}]]){
  test('a superseded near-end observation cannot prepare after '+name,async()=>{
    const f=fixture(),held=deferred();
    f.manager.player.use(f.preload.plugin);
    try{
      await f.playlist.next({play:true});await flush();
      const entry=f.current();
      entry.reader(()=>held.promise);await flush();
      entry.update({currentTime:95,...patch});entry.reader(null);
      held.resolve({duration:100,currentTime:95,paused:false,ended:false,live:false,loading:false,seeking:false});
      await flush();
      assert.equal(f.manager.preparationReserved,false);
      assert.deepEqual(f.calls,['open:a','play:a']);
      assert.deepEqual(f.prepared,[]);
    }finally{held.resolve({});await f.destroy()}
  });
}

test('superseded near-end sample uses the newest position for preparation policy',async()=>{
  const contexts=[],f=fixture({options:{shouldPrepare:ctx=>{contexts.push(ctx);return true}}}),held=deferred();
  f.manager.player.use(f.preload.plugin);
  try{
    await f.playlist.next({play:true});await flush();
    const entry=f.current();
    entry.reader(()=>held.promise);await flush();
    entry.update({currentTime:98});entry.reader(null);
    held.resolve({duration:100,currentTime:91,paused:false,ended:false,live:false});
    await flush();
    assert.deepEqual(contexts.map(ctx=>ctx.position),[98]);
    assert.deepEqual(f.calls,['open:a','play:a','prepare:b']);
  }finally{held.resolve({});await f.destroy()}
});

test('obsolete media observations do not reach the host projection',async()=>{
  let mapping=null;const positions=[],f=fixture({options:{coordinates:()=>mapping}}),held=deferred();
  f.manager.player.use(f.preload.plugin);
  try{
    await f.playlist.next({play:true});await flush();
    mapping={player:f.manager.player,sourceRevision:f.manager.player.sourceRevision,
      project(state){positions.push(state.currentTime);return state},resolveSeek:time=>time};
    const entry=f.current();
    entry.reader(()=>held.promise);await flush();
    entry.update({currentTime:98});entry.reader(null);
    held.resolve({duration:100,currentTime:91,paused:false,ended:false,live:false});
    await flush();
    assert.deepEqual(positions,[98]);
    assert.deepEqual(f.calls,['open:a','play:a','prepare:b']);
  }finally{held.resolve({});await f.destroy()}
});

test('a policy notification that pauses playback cannot authorize obsolete preparation',async()=>{
  let checked=0;
  const f=fixture({options:{shouldPrepare(){
    checked++;
    f.current().update({paused:true});
    return true;
  }}});
  f.manager.player.use(f.preload.plugin);
  try{
    await f.playlist.next({play:true});await flush();
    f.current().update({currentTime:95});await flush();
    assert.equal(checked,1);
    assert.equal(f.manager.preparationReserved,false);
    assert.deepEqual(f.calls,['open:a','play:a']);
    assert.deepEqual(f.prepared,[]);
  }finally{await f.destroy()}
});

test('a projection notification that pauses playback invalidates the projected observation',async()=>{
  let mapping=null,checked=0,changed=false;
  const f=fixture({options:{coordinates:()=>mapping,shouldPrepare(){checked++;return true}}});
  f.manager.player.use(f.preload.plugin);
  try{
    await f.playlist.next({play:true});await flush();
    mapping={player:f.manager.player,sourceRevision:f.manager.player.sourceRevision,
      project(state){
        if(state.currentTime===95&&!changed){
          changed=true;
          f.current().update({paused:true});
        }
        return state;
      },resolveSeek:time=>time};
    f.current().update({currentTime:95});await flush();
    assert.equal(changed,true);
    assert.equal(checked,0);
    assert.equal(f.manager.preparationReserved,false);
    assert.deepEqual(f.calls,['open:a','play:a']);
    assert.deepEqual(f.prepared,[]);
  }finally{await f.destroy()}
});

test('a rejected superseded media read cannot consume the fresh preparation attempt',async()=>{
  const f=fixture(),held=deferred(),failure=Error('obsolete SDK state read');
  f.manager.player.use(f.preload.plugin);
  try{
    await f.playlist.next({play:true});await flush();
    const entry=f.current();
    entry.reader(()=>held.promise);await flush();
    entry.update({currentTime:98});entry.reader(null);
    held.reject(failure);await flush();
    assert.deepEqual(f.errors,[]);
    assert.deepEqual(f.calls,['open:a','play:a','prepare:b']);
    assert.equal(f.preload.getState().phase,'prepared');
    assert.equal(f.prepared[0].position,98);
  }finally{held.resolve({});await f.destroy()}
});

test('a reentrant notification during failure classification preserves the fresh attempt',async()=>{
  let mapping=null,armed=false,reentered=false;
  const f=fixture({options:{coordinates(){
    if(armed&&!reentered){
      reentered=true;
      f.current().update({currentTime:98});
    }
    return mapping;
  }}}),held=deferred();
  f.manager.player.use(f.preload.plugin);
  try{
    await f.playlist.next({play:true});await flush();
    mapping={player:f.manager.player,sourceRevision:f.manager.player.sourceRevision,project:state=>state,resolveSeek:time=>time};
    const entry=f.current();
    let first=true;
    entry.reader(()=>{if(first){first=false;return held.promise}return {duration:100,currentTime:98,paused:false,ended:false,live:false}});await flush();
    armed=true;
    // The rejection handler consults the coordinate resolver, which emits
    // a newer observation synchronously while the older failure is handled.
    held.reject(Error('obsolete SDK state read'));
    // Replace the source of the next read without emitting until the
    // coordinate resolver itself has issued the state notification.
    await flush();
    entry.reader(null);await flush();
    assert.equal(reentered,true);
    assert.deepEqual(f.errors,[]);
    assert.deepEqual(f.calls,['open:a','play:a','prepare:b']);
    assert.equal(f.preload.getState().phase,'prepared');
  }finally{held.resolve({});await f.destroy()}
});
