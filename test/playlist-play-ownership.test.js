import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoPlaylist} from '../src/playlist.js';

const items=['a','b'].map(id=>({id,source:{kind:'custom',src:id}}));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
function fixture(){
  const loads=[],played=[],gate=deferred();
  let selected=null;
  const player=createVideoPlayer({
    getState:()=>({}),subscribe:()=>()=>{},pause(){},
    loadSource(source){
      loads.push(source.src);
      selected=source.src;
      if(source.src==='external')return gate.promise;
    },
    play(){played.push(selected)}
  });
  const list=createVideoPlaylist(player,items);
  return {player,list,loads,played,gate,destroy(){gate.resolve();list.destroy();player.destroy()}};
}

for(const operation of ['next','reload']){
  test('unconditional '+operation+' cannot start a replacement admitted by a commit observer',async()=>{
    const f=fixture(),{player,list}=f;
    let replacement;
    try{
      await list.next();
      list.subscribe(state=>{
        if(state.pendingIndex===null&&state.currentSourceRevision>1&&!replacement){
          replacement=player.loadSource({kind:'custom',src:'external'});
        }
      });
      const selected=await list[operation]({play:true});
      assert.equal(selected.currentIndex,operation==='next'?1:0);
      assert.equal(selected.currentSourceRevision,2);
      assert.equal(player.sourceRevision,3);
      assert.equal(player.sourceLoading,true);
      assert.deepEqual(f.played,[]);
      f.gate.resolve();await replacement;
      assert.deepEqual(f.loads,['a',operation==='next'?'b':'a','external']);
      assert.deepEqual(f.played,[]);
    }finally{f.gate.resolve();await replacement;f.destroy()}
  });
}

test('reselect cannot play a source that no longer belongs to the selection',async()=>{
  const f=fixture(),{player,list}=f;
  try{
    await list.next();
    const replacing=player.loadSource({kind:'custom',src:'external'});
    f.gate.resolve();await replacing;
    const selected=await list.select(0,{play:true});
    assert.equal(selected.currentIndex,0);
    assert.equal(selected.currentSourceRevision,1);
    assert.equal(player.sourceRevision,2);
    assert.deepEqual(f.played,[]);
    await list.next({play:true});
    assert.deepEqual(f.loads,['a','external','b']);
    assert.deepEqual(f.played,['b']);
  }finally{f.destroy()}
});

test('manual next, reselect and reload still play their matching committed source',async()=>{
  const f=fixture(),{list}=f;
  try{
    await list.next({play:true});
    await list.select(0,{play:true});
    await list.reload({play:true});
    await list.next({play:true});
    assert.deepEqual(f.loads,['a','a','b']);
    assert.deepEqual(f.played,['a','a','a','b']);
  }finally{f.destroy()}
});
