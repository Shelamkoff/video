import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoHistory} from '../src/history.js';

const record={position:12,duration:40,completed:false,updatedAt:1};
const storageKey='video.history.v1:'+JSON.stringify(['show','a']);
const state={currentTime:20,duration:40,paused:true,ended:false,live:false};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const item={id:'a'},listeners=new Set(),cleanup=[],errors=[],writes=[],seeks=[];
  const values=new Map([[storageKey,JSON.stringify(record)]]);
  let reader=()=>state,reads=0,projections=0,blocked=false;
  const player={sourceRevision:0,capabilities:{seek:true,timeline:true},
    getState(){reads++;return reader()},getTimeline:()=>({seekable:[[0,40]]}),
    seek:time=>{seeks.push(time)},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)}};
  const original={player,sourceRevision:0,project(raw){projections++;return raw},resolveSeek:time=>time};
  let mapping=original;
  const playlist={getState:()=>({items:[item],current:item,pendingIndex:null,currentSourceRevision:0,revision:0}),subscribe:()=>()=>{}};
  const storage={getItem:key=>values.get(key)??null,setItem(key,value){values.set(key,value);writes.push(key)},removeItem(key){values.delete(key);writes.push(key)}};
  const history=createVideoHistory(player,playlist,{key:'show',storage,now:()=>2,blocked:()=>blocked,coordinates:()=>mapping,onError:error=>errors.push(error)});
  history.plugin.setup({player,onCleanup:fn=>cleanup.push(fn)});
  const dispose=()=>{while(cleanup.length)cleanup.pop()()};
  return {history,player,errors,writes,seeks,values,storage,dispose,
    reads:()=>reads,projections:()=>projections,emit(){for(const fn of [...listeners])fn()},
    hold(){let resolve,reject;const pending=new Promise((a,b)=>{resolve=a;reject=b});reader=()=>pending;return {resolve,reject}},
    invalidate(kind){if(kind==='source')player.sourceRevision++;if(kind==='mapping')mapping=null;if(kind==='blocked')blocked=true;if(kind==='uninstall')dispose()}};
}

for(const operation of ['save','restore','autosave']){
  test('history '+operation+' discards obsolete observations before projecting content time',async()=>{
    for(const kind of ['source','mapping','blocked','uninstall']){
      const f=fixture();
      try{
        await settle();
        const before=f.projections(),reads=f.reads(),held=f.hold();
        let pending;
        if(operation==='autosave')f.emit();else pending=f.history[operation]();
        assert.equal(f.reads(),reads+1);
        f.invalidate(kind);held.resolve({...state,paused:operation!=='autosave'});
        if(pending)assert.equal(await pending,null,kind);
        await settle();
        assert.equal(f.projections(),before,kind);
        assert.deepEqual(f.writes,[],kind);
        assert.deepEqual(f.seeks,[],kind);
        assert.deepEqual(f.errors,[],kind);
        assert.deepEqual(JSON.parse(f.values.get(storageKey)),record);
      }finally{f.dispose()}
    }
  });
}

test('history automatic reads suppress a late failure of an obsolete mapping without a new media event',async()=>{
  const f=fixture();
  try{
    await settle();const held=f.hold();f.emit();f.invalidate('mapping');
    held.reject(Error('obsolete provider read'));await settle();
    assert.deepEqual(f.errors,[]);
    assert.deepEqual(f.writes,[]);
  }finally{f.dispose()}
});

test('history still saves and restores current content and reports current automatic failures',async()=>{
  const f=fixture();
  try{
    await settle();
    assert.equal((await f.history.save()).position,20);
    assert.equal(await f.history.restore(),20);
    assert.deepEqual(f.seeks,[20]);
    const held=f.hold(),failure=Error('current provider read');f.emit();held.reject(failure);await settle();
    assert.deepEqual(f.errors,[failure]);
    assert.deepEqual(f.writes,[storageKey]);
  }finally{f.dispose()}
});
