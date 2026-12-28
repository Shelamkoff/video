import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVideoPlayer, SourceCommandInProgressError } from '../src/index.js';
import { createVideoPlaylist, PlaylistDestroyedError } from '../src/playlist.js';

function deferred() {
  let resolve, reject;
  const promise=new Promise((a,b)=>{resolve=a;reject=b});
  return {promise,resolve,reject};
}
function fixture(loadSource, play=()=>{}) {
  const calls=[];
  const player=createVideoPlayer({
    getState:()=>({}),subscribe:()=>()=>{},pause(){},play,
    loadSource(source){calls.push(source.src);return loadSource?.(source);}
  });
  const items=['a','b','c'].map(id=>({id,title:id,source:{kind:'custom',src:id}}));
  return {player,items,calls};
}

test('playlist owns immutable metadata and does not reload an adopted source',async()=>{
  const {player,items,calls}=fixture();
  const playlist=createVideoPlaylist(player,items,{initialIndex:0});
  items[0].source.src='changed';
  const state=playlist.getState();
  assert.equal(state.current.source.src,'a');
  assert.equal(Object.isFrozen(state.items),true);
  assert.equal(Object.isFrozen(state.current.source),true);
  await playlist.select(0);
  assert.deepEqual(calls,[]);
  await playlist.next();
  assert.deepEqual(calls,['b']);
  assert.equal(playlist.getState().currentIndex,1);
  playlist.destroy();
  player.destroy();
});

test('queued next actions resolve against committed indices in order',async()=>{
  const first=deferred(), second=deferred();
  const {player,items,calls}=fixture(source=>source.src==='b'?first.promise:second.promise);
  const playlist=createVideoPlaylist(player,items,{initialIndex:0});
  const pending=playlist.next();
  const queued=playlist.next();
  assert.deepEqual(calls,['b']);
  assert.equal(playlist.getState().pendingIndex,1);
  assert.equal(playlist.getState().currentIndex,0);
  first.resolve();
  const firstState=await pending;
  assert.equal(firstState.currentIndex,1);
  await Promise.resolve();
  assert.deepEqual(calls,['b','c']);
  second.resolve();
  assert.equal((await queued).currentIndex,2);
  assert.equal(playlist.getState().canNext,false);
  playlist.destroy();player.destroy();
});

test('repeat wraps; nonrepeating boundary and empty playlist do nothing',async()=>{
  const {player,items,calls}=fixture();
  const none=createVideoPlaylist(player,items,{initialIndex:2});
  assert.equal((await none.next()).currentIndex,2);
  none.destroy();
  const loop=createVideoPlaylist(player,items,{initialIndex:2,repeat:true});
  assert.equal((await loop.next()).currentIndex,0);
  assert.equal((await loop.previous()).currentIndex,2);
  loop.destroy();
  const empty=createVideoPlaylist(player,[]);
  assert.equal((await empty.next()).currentIndex,null);
  assert.equal((await empty.previous()).canPrevious,false);
  await assert.rejects(empty.select(0),RangeError);
  assert.deepEqual(calls,['a','c']);
  empty.destroy();player.destroy();
});

test('load failure clears uncertain selection; playback failure preserves accepted selection',async()=>{
  const {player,items,calls}=fixture(source=>{if(source.src==='b')throw Error('load failed')},()=>{throw Error('autoplay blocked')});
  const list=createVideoPlaylist(player,items,{initialIndex:0});
  await assert.rejects(list.select(1),/load failed/);
  assert.equal(list.getState().currentIndex,null);
  assert.equal(list.getState().currentSourceRevision,null);
  await assert.rejects(list.select(2,{play:true}),/autoplay blocked/);
  assert.equal(list.getState().currentIndex,2);
  assert.deepEqual(calls,['b','c']);
  list.destroy();player.destroy();
});

test('destruction rejects active and queued waits and prevents late playback or notification',async()=>{
  const wait=deferred();
  let played=0, notifications=0;
  const {player,items,calls}=fixture(()=>wait.promise,()=>played++);
  const list=createVideoPlaylist(player,items);
  list.subscribe(()=>notifications++);
  const pending=list.select(0,{play:true});
  const queued=list.select(1);
  const first=assert.rejects(pending,PlaylistDestroyedError);
  const second=assert.rejects(queued,PlaylistDestroyedError);
  assert.equal(notifications,1);
  list.destroy();list.destroy();
  await Promise.all([first,second]);
  wait.resolve();
  await Promise.resolve();await Promise.resolve();await Promise.resolve();
  assert.equal(played,0);
  assert.equal(notifications,1);
  assert.deepEqual(calls,['a']);
  await assert.rejects(list.next(),PlaylistDestroyedError);
  assert.throws(()=>list.getState(),PlaylistDestroyedError);
  player.destroy();
});

test('observer errors and independent unsubscription cannot corrupt navigation',async()=>{
  const {player,items}=fixture();
  let failures=0, notices=0;
  const list=createVideoPlaylist(player,items,{onListenerError:()=>failures++});
  list.subscribe(()=>{throw Error('observer')});
  const listener=()=>notices++;
  const off=list.subscribe(listener);
  list.subscribe(listener);
  off();off();
  const result=await list.next();
  assert.equal(result.currentIndex,0);
  assert.equal(failures,2);
  assert.equal(notices,2);
  list.destroy();player.destroy();
});

test('invalid inputs do not request media',async()=>{
  const {player,items,calls}=fixture();
  assert.throws(()=>createVideoPlaylist(player,[items[0],items[0]]),TypeError);
  assert.throws(()=>createVideoPlaylist(player,items,{initialIndex:3}),RangeError);
  const list=createVideoPlaylist(player,items);
  await assert.rejects(list.select(-1),RangeError);
  await assert.rejects(list.next({play:1}),TypeError);
  assert.deepEqual(calls,[]);
  list.destroy();player.destroy();
});

test('navigation queue is bounded',async()=>{
  const wait=deferred();
  const {player,items}=fixture(()=>wait.promise);
  const list=createVideoPlaylist(player,items);
  const jobs=Array.from({length:33},()=>list.next());
  await assert.rejects(list.next(),/queue is full/);
  const settled=Promise.allSettled(jobs);
  list.destroy();
  assert.equal((await settled).filter(result=>result.status==='rejected').length,33);
  wait.resolve();
  player.destroy();
});

test('conditional navigation cannot skip a manually selected item, even after an ABA selection',async()=>{
  const playing=deferred();
  const {player,items,calls}=fixture(undefined,()=>playing.promise);
  const list=createVideoPlaylist(player,items,{initialIndex:0});
  const old=list.getState().revision;
  const wait=list.select(0,{play:true});
  const manual=list.select(1);
  const back=list.select(0);
  const stale=list.next({expectedRevision:old});
  playing.resolve();
  await Promise.all([wait,manual,back,stale]);
  assert.deepEqual(calls,['b','a']);
  assert.equal(list.getState().currentIndex,0);
  assert.notEqual(list.getState().revision,old);
  await assert.rejects(list.next({expectedRevision:-1}),TypeError);
  list.destroy();player.destroy();
});

test('playlist retains its confirmed selection when a source command barrier refuses navigation',async()=>{
  const wait=deferred();
  const {player,items,calls}=fixture(undefined,()=>wait.promise);
  const playlist=createVideoPlaylist(player,items,{initialIndex:0});
  const snapshots=[];
  playlist.subscribe(state=>snapshots.push([state.currentIndex,state.pendingIndex]));
  const command=player.play();
  await assert.rejects(playlist.next(),SourceCommandInProgressError);
  assert.deepEqual(calls,[]);
  assert.equal(playlist.getState().currentIndex,0);
  assert.equal(playlist.getState().current.id,'a');
  assert.equal(playlist.getState().currentSourceRevision,0);
  assert.equal(playlist.getState().pendingIndex,null);
  assert.equal(player.sourceRevision,0);
  assert.deepEqual(snapshots,[[0,1],[0,null]]);
  wait.resolve();await command;
  await playlist.next();
  assert.equal(playlist.getState().currentIndex,1);
  assert.deepEqual(calls,['b']);
  playlist.destroy();player.destroy();
});


test('playlist validates configuration, metadata, listeners and navigation revisions',async()=>{
  const {player,items,calls}=fixture();
  for(const candidate of [null,{}, {capabilities:{source:false}}])assert.throws(()=>createVideoPlaylist(candidate,items),TypeError);
  for(const input of [null,[null],[{...items[0],id:5}],[{...items[0],id:' '}],[{...items[0],title:5}]])assert.throws(()=>createVideoPlaylist(player,input),TypeError);
  assert.throws(()=>createVideoPlaylist(player,items,{repeat:1}),TypeError);
  assert.throws(()=>createVideoPlaylist(player,items,{onListenerError:null}),TypeError);
  const list=createVideoPlaylist(player,[{id:'a',source:items[0].source}],{repeat:true});
  assert.equal(list.getState().current,null);
  assert.equal((await list.previous()).current.title,'');
  assert.equal(list.getState().canNext,false);
  assert.equal(list.getState().canPrevious,false);
  await list.next();
  for(const value of [NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER+1])await assert.rejects(list.next({expectedRevision:value}),TypeError);
  assert.throws(()=>list.subscribe(null),TypeError);
  assert.deepEqual(calls,['a']);
  list.destroy();
  assert.throws(()=>list.subscribe(()=>{}),PlaylistDestroyedError);
  await assert.rejects(list.select(0),PlaylistDestroyedError);
  player.destroy();
});

test('playlist destruction inside a pending notification prevents a provider load and later observers',async()=>{
  const {player,items,calls}=fixture();
  const list=createVideoPlaylist(player,items);
  let notices=0;
  list.subscribe(()=>list.destroy());
  list.subscribe(()=>notices++);
  await assert.rejects(list.next(),PlaylistDestroyedError);
  assert.deepEqual(calls,[]);
  assert.equal(notices,0);
  player.destroy();
});

test('playlist observer error reporting cannot block other listeners or a committed source',async()=>{
  const {player,items}=fixture();
  const list=createVideoPlaylist(player,items,{onListenerError(){throw Error('report failed')}});
  let first=0,second=0;
  const off=list.subscribe(()=>{first++;throw Error('observer failed')});
  list.subscribe(()=>{second++;off()});
  await list.next();
  assert.equal(first,1);
  assert.equal(second,2);
  assert.equal(list.getState().currentIndex,0);
  list.destroy();player.destroy();
});

test('conditional source navigation becomes a no-op after an unrelated external load',async()=>{
  const {player,items,calls}=fixture();
  const list=createVideoPlaylist(player,items,{initialIndex:0});
  const old=list.getState();
  await player.loadSource({kind:'custom',src:'external'});
  const result=await list.next({expectedRevision:old.revision,expectedSourceRevision:old.currentSourceRevision,play:true});
  assert.equal(result.currentIndex,0);
  assert.equal(result.revision,old.revision);
  assert.equal(result.pendingIndex,null);
  assert.deepEqual(calls,['external']);
  for(const value of [-1,NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER+1]){
    await assert.rejects(list.next({expectedSourceRevision:value}),TypeError);
  }
  await list.next(); // Manual navigation does not require the old source to remain adopted.
  assert.deepEqual(calls,['external','b']);
  assert.equal(list.getState().currentSourceRevision,player.sourceRevision);
  list.destroy();player.destroy();
});

test('queued navigation cancellation is checked independently of selection and media revisions',async()=>{
  const hold=deferred(),{player,items,calls}=fixture(undefined,()=>hold.promise);
  const list=createVideoPlaylist(player,items,{initialIndex:0});
  const controller=new AbortController(),before=list.getState();
  const playing=list.select(0,{play:true});
  const pending=list.next({expectedRevision:before.revision,expectedSourceRevision:before.currentSourceRevision,signal:controller.signal});
  controller.abort();
  hold.resolve();await playing;
  assert.deepEqual(await pending,before);
  assert.deepEqual(calls,[]);
  await list.next({signal:controller.signal});assert.deepEqual(calls,[]);
  await assert.rejects(list.reload({signal:controller.signal}),{name:'PlaylistReloadConflictError'});
  for(const signal of [null,1,{}, {aborted:false}])await assert.rejects(list.next({signal}),TypeError);
  await list.next();assert.deepEqual(calls,['b']);
  list.destroy();player.destroy();
});

test('abort during pending publication suppresses admission and clears the pending selection',async()=>{
  const {player,items,calls}=fixture(),list=createVideoPlaylist(player,items,{initialIndex:0}),controller=new AbortController();
  const seen=[];list.subscribe(state=>{seen.push([state.currentIndex,state.pendingIndex]);if(state.pendingIndex===1)controller.abort()});
  const result=await list.next({signal:controller.signal});
  assert.equal(result.currentIndex,0);assert.equal(result.pendingIndex,null);
  assert.equal(player.sourceRevision,0);assert.deepEqual(calls,[]);
  assert.deepEqual(seen,[[0,1],[0,null]]);
  await list.next();assert.deepEqual(calls,['b']);
  list.destroy();player.destroy();
});

test('abort after source admission preserves the accepted selection but prevents follow-up play',async()=>{
  const hold=deferred();let played=0;
  const {player,items,calls}=fixture(()=>hold.promise,()=>played++);
  const list=createVideoPlaylist(player,items,{initialIndex:0}),controller=new AbortController();
  const pending=list.next({play:true,signal:controller.signal});
  assert.deepEqual(calls,['b']);controller.abort();hold.resolve();
  const result=await pending;
  assert.equal(result.currentIndex,1);assert.equal(result.currentSourceRevision,1);assert.equal(result.pendingIndex,null);
  assert.equal(played,0);assert.equal(list.getState().current.id,'b');
  list.destroy();player.destroy();
});

test('source admission policy runs after pending notification and refuses a load without changing adopted media',async()=>{
  const {player,items,calls}=fixture();
  const list=createVideoPlaylist(player,items,{initialIndex:0});
  let permitted=true,checks=0;
  const off=list.subscribe(state=>{if(state.pendingIndex===1)permitted=false});
  const result=await list.next({canLoad(){checks++;return permitted}});
  assert.equal(checks,1);
  assert.equal(result.currentIndex,0);assert.equal(result.pendingIndex,null);
  assert.equal(player.sourceRevision,0);assert.deepEqual(calls,[]);
  off();permitted=true;
  await list.next({canLoad:()=>permitted});
  assert.deepEqual(calls,['b']);assert.equal(list.getState().currentIndex,1);
  await list.select(1,{canLoad(){throw Error('reselection is not a source load')}});
  assert.deepEqual(calls,['b']);
  list.destroy();player.destroy();
});

test('source admission validates policy output and rechecks cancellation and source identity after the callback',async()=>{
  const {player,items,calls}=fixture();
  const list=createVideoPlaylist(player,items,{initialIndex:0});
  for(const canLoad of [null,false,1,{}])await assert.rejects(list.next({canLoad}),TypeError);
  for(const value of [undefined,1,'yes',null]){
    await assert.rejects(list.next({canLoad:()=>value}),TypeError);
    assert.equal(list.getState().pendingIndex,null);
  }
  assert.deepEqual(calls,[]);
  const controller=new AbortController();
  await list.next({signal:controller.signal,canLoad(){controller.abort();return true}});
  assert.deepEqual(calls,[]);assert.equal(list.getState().currentIndex,0);
  let external;
  const prior=list.getState();
  await list.next({expectedSourceRevision:prior.currentSourceRevision,canLoad(){
    external=player.loadSource({kind:'custom',src:'external'});return true;
  }});
  await external;
  assert.deepEqual(calls,['external']);assert.equal(list.getState().currentIndex,0);
  assert.equal(list.getState().pendingIndex,null);
  list.destroy();player.destroy();
});

test('destroy during navigation option reads rejects instead of queuing an orphan job', async()=>{
  const {player,items,calls}=fixture();
  const playlist=createVideoPlaylist(player,items,{initialIndex:0});
  try {
    const next=playlist.next({get play(){playlist.destroy();return true;}});
    await assert.rejects(Promise.race([
      next,
      new Promise(resolve=>setImmediate(resolve))
    ]),PlaylistDestroyedError);
    assert.deepEqual(calls,[]);
  } finally { playlist.destroy();player.destroy(); }
});

test('playlist validates and stores the same item identity for accessor-backed metadata',()=>{
  const {player,items}=fixture();
  let reads=0;
  Object.defineProperty(items[1],'id',{get:()=>++reads===1?'b':'a'});
  try {
    const playlist=createVideoPlaylist(player,items);
    try {
      assert.deepEqual(playlist.getState().items.map(item=>item.id),['a','b','c']);
    } finally { playlist.destroy(); }
  } finally { player.destroy(); }
});

for (const stage of ['pending', 'pending with policy', 'committed']) {
  test('destroying the playlist while reading cancellation after '+stage+' notification prevents further commands', async()=>{
    let played=false, armed=false, checked=false;
    const {player,items,calls}=fixture(undefined,()=>{played=true;});
    const playlist=createVideoPlaylist(player,items,{initialIndex:0});
    const {signal}=new AbortController();
    playlist.subscribe(state=>{
      armed=stage==='committed' ? state.currentIndex===1 : state.pendingIndex===1;
    });
    Object.defineProperty(signal,'aborted',{get(){
      if(armed) playlist.destroy();
      return false;
    }});
    try {
      const canLoad=stage==='pending with policy' ? ()=>{checked=true;return true;} : undefined;
      await assert.rejects(playlist.next({signal,play:true,canLoad}),PlaylistDestroyedError);
      assert.equal(checked,false);
      assert.deepEqual(calls,stage==='committed'?['b']:[]);
      assert.equal(played,false);
    } finally { playlist.destroy();player.destroy(); }
  });
}
