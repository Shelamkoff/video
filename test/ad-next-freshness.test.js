import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createAdController} from '../src/ads.js';
import {createAdPlaylistCompletion} from '../src/ads/playlist.js';
import {createNextItemCountdown} from '../src/countdown.js';

function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no});
  return {promise,resolve,reject};
}
async function settle(){for(let i=0;i<160;i++)await Promise.resolve()}

function fixture(gate){
  let state={currentTime:0,duration:100,paused:true,ended:false,live:false,seeking:false,volume:1};
  const calls=[],listeners=new Set(),errors=[],contexts=[],pendingReads=[],allReads=[],pendingListeners=[];
  let heldReads=0;
  const update=patch=>{state={...state,...patch};for(const listener of [...listeners])listener()};
  const player=createVideoPlayer({
    getState(){
      const sample={...state},held=pendingReads.shift();
      if(!held)return sample;
      heldReads++;return held.promise.then(()=>sample);
    },
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    play(){calls.push('play');update({currentTime:state.ended?0:state.currentTime,paused:false,ended:false})},
    pause(){update({paused:true})},
    seek(seconds){calls.push('seek:'+seconds);update({currentTime:seconds,ended:false})},
    setVolume(volume){update({volume})},
    loadSource(source){calls.push('load:'+source.src);update({currentTime:0,paused:true,ended:false})}
  });
  const playlist=createVideoPlaylist(player,['a','b'].map(id=>({id,source:{kind:'custom',src:id}})),{initialIndex:0});
  playlist.subscribe(selection=>{if(selection.pendingIndex!==null)pendingListeners.push(listeners.size)});
  const countdown=createNextItemCountdown();
  const holdNextRead=()=>{const held=deferred();pendingReads.push(held);allReads.push(held);return held};
  let first;
  const complete=createAdPlaylistCompletion(player,playlist,()=>ads.play(),gate?{beforeNext:countdown.wait}:undefined);
  const ads=createAdController(player,{schedule:[],providers:[],onContentEnded(ctx){
    contexts.push(ctx);
    if(!gate)first=holdNextRead();
    return complete(ctx);
  },onError:error=>errors.push(error)});
  const off=player.use(ads.plugin);
  return {player,playlist,ads,countdown,calls,errors,contexts,update,off,pendingListeners,holdNextRead,heldReads:()=>heldReads,
    listenerCount:()=>listeners.size,
    async begin(){
      await ads.play();await settle();
      update({currentTime:100,paused:true,ended:true});await settle();
      assert.equal(contexts.length,1);
      if(gate){
        assert.equal(countdown.getState().phase,'waiting');
        first=holdNextRead();assert.equal(countdown.advance(),true);await settle();
      }
      assert.equal(heldReads,1);
      assert.equal(ads.getState().busy,false);
      return first;
    },
    destroy(){for(const held of allReads)held.resolve();countdown.destroy();off();playlist.destroy();player.destroy()}
  };
}

for(const gate of [false,true]){
  const label=gate?'after countdown':'without countdown';
  test('a seek '+label+' invalidates an unfinished next-item end observation',async()=>{
    const f=fixture(gate);
    try{
      const first=await f.begin();
      await f.player.seek(5);
      assert.equal(f.contexts[0].signal.aborted,false);
      first.resolve();await settle();
      assert.deepEqual(f.calls,['play','seek:5']);
      assert.equal(f.playlist.getState().current.id,'a');
      assert.equal(f.player.sourceRevision,0);
      assert.equal(f.listenerCount(),1);
      assert.deepEqual(f.errors,[]);
    }finally{f.destroy()}
  });
  test('a newer ended notification '+label+' requires another current sample before advancing',async()=>{
    const f=fixture(gate);
    try{
      const first=await f.begin(),second=f.holdNextRead();
      await f.player.setVolume(.6);first.resolve();await settle();
      assert.equal(f.heldReads(),2);
      assert.deepEqual(f.calls,['play']);
      assert.equal(f.playlist.getState().current.id,'a');
      second.resolve();await settle();
      assert.deepEqual(f.calls,['play','load:b','play']);
      assert.equal(f.playlist.getState().current.id,'b');
      assert.deepEqual(f.pendingListeners,[1],'freshness subscription released before navigation');
      assert.equal(f.listenerCount(),1);
      assert.deepEqual(f.errors,[]);
    }finally{f.destroy()}
  });
  test('replay '+label+' detaches the freshness observation even if its provider read stalls',async()=>{
    const f=fixture(gate);
    try{
      const first=await f.begin();
      assert.equal(f.listenerCount(),2);
      await f.ads.play();await settle();
      assert.equal(f.contexts[0].signal.aborted,true);
      assert.equal(f.listenerCount(),1);
      assert.equal(f.playlist.getState().current.id,'a');
      first.reject(Error('retired next-item observation'));await settle();
      assert.deepEqual(f.calls,['play','play']);
      assert.deepEqual(f.errors,[]);
    }finally{f.destroy()}
  });
  for(const action of ['source','removal'])test('a '+action+' change '+label+' releases a pending next-item observation',async()=>{
    const f=fixture(gate);
    try{
      const first=await f.begin();
      if(action==='source')await f.player.loadSource({kind:'custom',src:'replacement'});
      else f.off();
      await settle();
      assert.equal(f.contexts[0].signal.aborted,true);
      assert.equal(f.listenerCount(),action==='source'?1:0);
      assert.equal(f.playlist.getState().current.id,'a');
      first.resolve();await settle();
      assert.deepEqual(f.calls,action==='source'?['play','load:replacement']:['play']);
      assert.deepEqual(f.errors,[]);
    }finally{f.destroy()}
  });
  test('a current next-item observation failure '+label+' reports once and releases its subscription',async()=>{
    const f=fixture(gate),failure=Error('next-item observation failed');
    try{
      const first=await f.begin();
      first.reject(failure);await settle();
      assert.deepEqual(f.errors,[failure]);
      assert.deepEqual(f.calls,['play']);
      assert.equal(f.playlist.getState().current.id,'a');
      assert.equal(f.listenerCount(),1);
    }finally{f.destroy()}
  });
}
