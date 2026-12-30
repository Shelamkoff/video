import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVideoPlayer } from '../src/index.js';
import { createVideoPlaylist } from '../src/playlist.js';
import { createAutoAdvancePlugin } from '../src/plugins/auto-advance.js';

function deferred() {
  let resolve;
  const promise=new Promise(r=>{resolve=r});
  return {promise,resolve};
}
async function flush() { for(let i=0;i<32;i++) await Promise.resolve(); }
function fixture(initialEnded=false) {
  let ended=initialEnded;
  let reader=null;
  let plays=0;
  const calls=[];
  const listeners=new Set();
  const emit=()=>{for(const listener of listeners)listener()};
  const player=createVideoPlayer({
    getState(){return reader?reader():{ended}},
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){plays++},pause(){},
    loadSource(source){calls.push(source.src);ended=false;emit()}
  });
  const playlist=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  return {player,playlist,calls,plays:()=>plays,setEnded(value){ended=value;emit()},reader(fn){reader=fn;emit()},emit};
}

test('auto-advance moves once on end and starts the next item',async()=>{
  const f=fixture();
  const remove=f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  f.setEnded(true);f.emit();f.emit();
  await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.playlist.getState().currentIndex,1);
  assert.equal(f.plays(),1);
  f.setEnded(true);
  await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.setEnded(true);
  await flush();
  assert.deepEqual(f.calls,['b','c']);
  remove();f.playlist.destroy();f.player.destroy();
});

test('already ended item is not advanced until an actual non-ended observation',async()=>{
  const f=fixture(true);
  f.player.use(createAutoAdvancePlugin(f.playlist,{play:false}));
  await flush();
  f.emit();await flush();
  assert.deepEqual(f.calls,[]);
  f.setEnded(false);await flush();
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.plays(),0);
  f.playlist.destroy();f.player.destroy();
});

test('late ended read from the previous source cannot skip the newly selected item',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  const wait=deferred();
  f.reader(()=>wait.promise);
  await f.playlist.select(1);
  f.reader(null);
  wait.resolve({ended:true});
  await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.playlist.getState().currentIndex,1);
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.playlist.destroy();f.player.destroy();
});

test('removed plugin does not act on pending provider observations',async()=>{
  const f=fixture();
  const remove=f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  const wait=deferred();
  f.reader(()=>wait.promise);
  remove();
  wait.resolve({ended:true});
  await flush();
  assert.deepEqual(f.calls,[]);
  f.reader(null);f.setEnded(true);await flush();
  assert.deepEqual(f.calls,[]);
  f.playlist.destroy();f.player.destroy();
});

test('end-triggered navigation does not jump over a manually queued selection',async()=>{
  const hold=deferred();
  let ended=false, playCount=0;
  const calls=[], listeners=new Set();
  const emit=()=>{for(const listener of listeners)listener()};
  const player=createVideoPlayer({
    getState:()=>({ended}),subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){playCount++;return hold.promise},pause(){},
    loadSource(source){calls.push(source.src);ended=false;emit()}
  });
  const list=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  player.use(createAutoAdvancePlugin(list));
  await flush();
  const replay=list.select(0,{play:true});
  const manual=list.next();
  ended=true;emit();await flush();
  hold.resolve();
  await replay;await manual;await flush();
  assert.deepEqual(calls,['b']);
  assert.equal(list.getState().currentIndex,1);
  assert.equal(playCount,1);
  list.destroy();player.destroy();
});

test('unsettled previous selection read cannot block auto-advance for the new selection',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  const wait=deferred();
  f.reader(()=>wait.promise);
  f.reader(null);
  await f.playlist.select(1);
  await flush();
  f.setEnded(true);
  await flush();
  assert.deepEqual(f.calls,['b','c']);
  wait.resolve({ended:true});
  await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.playlist.destroy();f.player.destroy();
});

test('loading, paused and seeking observations cannot arm a fresh selection or advance a live stream',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));await flush();
  f.reader(()=>({ended:false,paused:true,loading:true}));
  await f.playlist.select(1);
  await flush();
  f.reader(()=>({ended:false,paused:true,loading:false}));await flush();
  f.reader(()=>({ended:false,paused:false,seeking:true}));await flush();
  f.reader(()=>({ended:true,paused:true}));await flush();
  assert.deepEqual(f.calls,['b']);
  f.reader(()=>({ended:false,paused:false,live:true}));await flush();
  f.reader(()=>({ended:true,paused:true,live:true}));await flush();
  assert.deepEqual(f.calls,['b']);
  f.reader(()=>({ended:false,paused:false,live:false}));await flush();
  f.reader(()=>({ended:true,paused:true,live:false}));await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.playlist.destroy();f.player.destroy();
});

test('stale end notification during a managed load cannot trigger another transition',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));await flush();
  await f.playlist.select(1);
  f.reader(()=>({ended:false,paused:false,loading:true}));await flush();
  f.reader(()=>({ended:true,paused:true,loading:true}));await flush();
  assert.deepEqual(f.calls,['b']);
  f.reader(()=>({ended:false,paused:false,loading:false}));await flush();
  f.reader(()=>({ended:true,paused:true,loading:false}));await flush();
  assert.deepEqual(f.calls,['b','c']);
  f.playlist.destroy();f.player.destroy();
});


test('auto-advance validates options before subscribing',()=>{
  const f=fixture();
  assert.throws(()=>createAutoAdvancePlugin(f.playlist,{play:1}),TypeError);
  assert.throws(()=>createAutoAdvancePlugin(f.playlist,{onError:null}),TypeError);
  f.playlist.destroy();f.player.destroy();
});

test('auto-advance reports read and navigation failure without automatically retrying an ended item',async()=>{
  let state={ended:false,paused:false},emit,readsFail=false,loads=0,plays=0;
  const readFailure=new Error('read failed'),playFailure=new Error('autoplay blocked'),errors=[];
  const player=createVideoPlayer({
    getState(){if(readsFail)throw readFailure;return state},
    subscribe(fn){emit=fn;return()=>{}},
    loadSource(){loads++;state={ended:false,paused:true}},
    play(){plays++;throw playFailure},pause(){}
  });
  const list=createVideoPlaylist(player,['a','b','c'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  player.use(createAutoAdvancePlugin(list,{onError(error){errors.push(error);throw Error('observer failed')}}));
  await flush();
  readsFail=true;emit();await flush();
  assert.deepEqual(errors,[readFailure]);
  readsFail=false;emit();await flush();
  state={ended:true,paused:true};emit();await flush();
  assert.equal(loads,1);assert.equal(plays,1);
  assert.equal(list.getState().currentIndex,1);
  assert.deepEqual(errors,[readFailure,playFailure]);
  state={ended:true,paused:true};emit();emit();await flush();
  assert.equal(loads,1);assert.equal(plays,1);
  state={ended:false,paused:false};emit();await flush();
  state={ended:true,paused:true};emit();await flush();
  assert.equal(loads,2);assert.equal(plays,2);
  assert.equal(list.getState().currentIndex,2);
  assert.deepEqual(errors,[readFailure,playFailure,playFailure]);
  player.destroy();list.destroy();
});

test('auto-advance remains inert without an adopted playlist selection',async()=>{
  const f=fixture();
  f.playlist.destroy();
  const list=createVideoPlaylist(f.player,[{id:'a',source:{kind:'custom',src:'a'}}]);
  f.player.use(createAutoAdvancePlugin(list));
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,[]);
  assert.equal(list.getState().currentIndex,null);
  await list.next();await flush();
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['a']);
  assert.equal(f.plays(),0);
  f.player.destroy();list.destroy();
});

test('unmanaged media never arms automatic navigation, and a later adopted item still advances',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));await flush();
  await f.player.loadSource({kind:'custom',src:'external'});await flush();
  let reads=0;
  f.reader(()=>{reads++;return {ended:false,paused:false}});await flush();
  f.reader(()=>{reads++;return {ended:true,paused:true}});await flush();
  assert.equal(reads,0);
  assert.deepEqual(f.calls,['external']);
  assert.equal(f.playlist.getState().currentIndex,0);
  assert.equal(f.plays(),0);
  f.reader(null);
  await f.playlist.select(1);await flush();
  f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['external','b','c']);
  assert.equal(f.plays(),1);
  f.playlist.destroy();f.player.destroy();
});

test('external load during pending automatic selection supersedes the transition',async()=>{
  const f=fixture(),errors=[];
  let external;
  f.player.use(createAutoAdvancePlugin(f.playlist,{onError:error=>errors.push(error)}));
  f.playlist.subscribe(state=>{
    if(state.pendingIndex===1&&!external)external=f.player.loadSource({kind:'custom',src:'external'});
  });
  await flush();f.setEnded(true);await flush();await external;await flush();
  assert.deepEqual(f.calls,['external']);
  assert.equal(f.plays(),0);
  assert.equal(f.playlist.getState().pendingIndex,null);
  assert.equal(f.playlist.getState().currentIndex,0);
  assert.deepEqual(errors,[]);
  f.playlist.destroy();f.player.destroy();
});

test('external load from an accepted automatic selection observer is not played by that selection',async()=>{
  const f=fixture(),errors=[];
  let external;
  f.player.use(createAutoAdvancePlugin(f.playlist,{onError:error=>errors.push(error)}));
  f.playlist.subscribe(state=>{
    if(state.currentIndex===1&&state.pendingIndex===null&&!external)external=f.player.loadSource({kind:'custom',src:'external'});
  });
  await flush();f.setEnded(true);await flush();await external;await flush();
  assert.deepEqual(f.calls,['b','external']);
  assert.equal(f.plays(),0);
  assert.deepEqual(errors,[]);
  assert.notEqual(f.playlist.getState().currentSourceRevision,f.player.sourceRevision);
  f.playlist.destroy();f.player.destroy();
});

test('removing auto-advance in pending navigation prevents source admission',async()=>{
  const f=fixture(),off=f.player.use(createAutoAdvancePlugin(f.playlist));
  f.playlist.subscribe(state=>{if(state.pendingIndex===1)off()});
  await flush();f.setEnded(true);await flush();
  assert.deepEqual(f.calls,[]);assert.equal(f.plays(),0);
  assert.equal(f.playlist.getState().currentIndex,0);assert.equal(f.playlist.getState().pendingIndex,null);
  f.playlist.destroy();f.player.destroy();
});

test('removing auto-advance from the accepted-selection observer prevents follow-up play',async()=>{
  const f=fixture(),off=f.player.use(createAutoAdvancePlugin(f.playlist));
  f.playlist.subscribe(state=>{if(state.currentIndex===1&&state.pendingIndex===null)off()});
  await flush();f.setEnded(true);await flush();
  assert.deepEqual(f.calls,['b']);assert.equal(f.plays(),0);
  assert.equal(f.playlist.getState().currentIndex,1);
  f.playlist.destroy();f.player.destroy();
});

test('an armed episode cannot advance on an ended observation while seeking',async()=>{
  const f=fixture(),off=f.player.use(createAutoAdvancePlugin(f.playlist));
  f.reader(()=>({ended:false,paused:false,seeking:false,live:false,loading:false}));
  await flush();
  const before=f.playlist.getState();
  f.reader(()=>({ended:true,paused:true,seeking:true,live:false,loading:false}));
  f.emit();f.emit();await flush();
  assert.deepEqual(f.calls,[]);
  assert.equal(f.plays(),0);
  assert.equal(f.player.sourceRevision,0);
  assert.deepEqual(f.playlist.getState(),before);
  // A transient end during a seek must not consume the armed transition.
  f.reader(()=>({ended:true,paused:true,seeking:false,live:false,loading:false}));
  await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.plays(),1);
  assert.equal(f.playlist.getState().currentIndex,1);
  assert.equal(f.player.sourceRevision,1);
  f.emit();await flush();
  assert.deepEqual(f.calls,['b']);
  off();f.playlist.destroy();f.player.destroy();
});

test('replay during a delayed end observation keeps the current item until it ends again',async()=>{
  const f=fixture();
  f.player.use(createAutoAdvancePlugin(f.playlist));
  await flush();
  const oldEnd=deferred();
  f.reader(()=>oldEnd.promise);
  f.reader(()=>({ended:false,paused:false})); // Replay on the same source.
  oldEnd.resolve({ended:true,paused:true});
  await flush();
  assert.deepEqual(f.calls,[]);
  assert.equal(f.plays(),0);
  assert.equal(f.playlist.getState().currentIndex,0);

  f.reader(()=>({ended:true,paused:true}));
  await flush();
  assert.deepEqual(f.calls,['b']);
  assert.equal(f.plays(),1);
  f.playlist.destroy();f.player.destroy();
});
