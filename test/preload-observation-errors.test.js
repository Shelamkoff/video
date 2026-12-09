import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoSessionManager} from '../src/session.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createPlaylistPreload} from '../src/plugins/preload.js';

const items=['a','b'].map(id=>({id,source:{kind:'custom',src:id}}));
const sample={duration:100,currentTime:95,paused:false,ended:false,live:false,loading:false,seeking:false};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function flush(){for(let i=0;i<120;i++)await Promise.resolve()}
async function fixture(){
  const errors=[],prepared=[],calls=[],hold=deferred();
  let reader=()=>({...sample,currentTime:0}),notify,mapping=null;
  function session(source,staged){
    const player=createVideoPlayer({
      getState:()=>staged?sample:reader(),
      subscribe(fn){if(!staged)notify=fn;return()=>{}},
      play(){},pause(){}
    });
    return {source,player,activate(){},destroy(){player.destroy()}};
  }
  const manager=createVideoSessionManager({
    openSource:source=>session(source,false),
    prepareSource(source){calls.push(source.src);return session(source,true)}
  });
  const playlist=createVideoPlaylist(manager.player,items);
  const preload=createPlaylistPreload(manager,playlist,{
    leadSeconds:10,shouldPrepare:()=>true,coordinates:()=>mapping,
    onError:error=>errors.push(error),onPrepared:context=>prepared.push(context)
  });
  manager.player.use(preload.plugin);
  await playlist.next();
  await flush();
  const map=(project=state=>state)=>({
    player:manager.player,sourceRevision:manager.player.sourceRevision,project,resolveSeek:time=>time
  });
  return {manager,playlist,preload,errors,prepared,calls,hold,map,
    mapping(value){mapping=value},
    read(fn){reader=fn},
    notify(){notify()},
    async destroy(){playlist.destroy();await manager.destroy()}
  };
}

for(const action of ['replace','remove']){
  test('obsolete preload read failure after mapping '+action+' does not consume preparation admission',async()=>{
    const f=await fixture(),failure=Error('obsolete read');
    let reads=0;
    try{
      f.mapping(f.map());
      f.read(()=>{reads++;return f.hold.promise});
      f.notify();await flush();
      assert.equal(reads,1);
      // Replace the mapping without notifying the plugin yet. A rejection
      // must revalidate it before claiming the current attempt failed.
      f.mapping(action==='replace'?f.map():null);
      f.read(()=>sample);
      f.hold.reject(failure);
      await flush();
      assert.deepEqual(f.errors,[]);
      assert.equal(f.preload.getState().phase,'idle');
      assert.equal(f.manager.preparationReserved,false);
      if(action==='remove')f.mapping(f.map());
      f.preload.refresh();await flush();
      assert.deepEqual(f.calls,['b']);
      assert.equal(f.manager.preparedSource.src,'b');
      assert.equal(f.prepared.length,1);
    }finally{await f.destroy()}
  });
}

test('projection that revokes its mapping and throws cannot fail the replacement attempt',async()=>{
  const f=await fixture(),failure=Error('obsolete projection');
  try{
    f.mapping(f.map(()=>{f.mapping(f.map());throw failure}));
    f.read(()=>sample);f.notify();await flush();
    assert.deepEqual(f.errors,[]);
    assert.equal(f.preload.getState().phase,'idle');
    f.preload.refresh();await flush();
    assert.deepEqual(f.calls,['b']);
    assert.equal(f.manager.preparedSource.src,'b');
  }finally{await f.destroy()}
});

test('current preload observation failure remains visible and consumes only its own attempt',async()=>{
  const f=await fixture(),failure=Error('current read');
  try{
    f.mapping(f.map());
    f.read(()=>f.hold.promise);f.notify();await flush();
    f.hold.reject(failure);await flush();
    assert.deepEqual(f.errors,[failure]);
    assert.equal(f.preload.getState().phase,'failed');
    f.read(()=>sample);f.preload.refresh();await flush();
    assert.deepEqual(f.calls,[]);
    assert.equal(f.manager.preparationReserved,false);
  }finally{await f.destroy()}
});
