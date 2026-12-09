import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoResume} from '../src/resume.js';

const key='video.resume.v1:episode';
const state={currentTime:20,duration:40,paused:true,ended:false,live:false};
function fixture(){
  const values=new Map([[key,'12']]),writes=[],seeks=[];
  let reader=()=>state,reads=0,projections=0,resolveHook=()=>{},storageHook=()=>{};
  const player={sourceRevision:0,capabilities:{seek:true,timeline:true},
    getState(){reads++;if(this.destroyed)throw Error('destroyed player');return reader()},
    getTimeline:()=>({seekable:[[0,40]]}),seek:time=>{seeks.push(time)}};
  const original={player,sourceRevision:0,project(raw){projections++;return raw},resolveSeek:time=>time};
  let mapping=original;
  const storage={getItem(key){const value=values.get(key)??null;storageHook();return value},
    setItem(key,value){values.set(key,value);writes.push(value)},removeItem(key){values.delete(key);writes.push(null)}};
  const resume=createVideoResume(player,{key:'episode',storage,coordinates(){resolveHook();return mapping}});
  return {resume,player,writes,seeks,values,reads:()=>reads,projections:()=>projections,
    hold(){let resolve;const pending=new Promise(r=>{resolve=r});reader=()=>pending;return resolve},
    invalidate(kind){if(kind==='source')player.sourceRevision++;if(kind==='mapping')mapping=null;if(kind==='destroy')player.destroyed=true;if(kind==='clear')resume.clear()},
    onResolve(fn){resolveHook=fn},onStorageRead(fn){storageHook=fn}};
}

for(const operation of ['save','restore']){
  test('resume '+operation+' discards obsolete observations before projecting content time',async()=>{
    for(const kind of ['source','mapping','destroy','clear']){
      const f=fixture(),release=f.hold();
      const pending=f.resume[operation]();assert.equal(f.reads(),1);
      f.invalidate(kind);const writes=f.writes.slice();release(state);
      assert.equal(await pending,null,kind);
      assert.equal(f.projections(),0,kind);
      assert.deepEqual(f.writes,writes,kind);assert.deepEqual(f.seeks,[],kind);
      assert.equal(f.values.get(key),kind==='clear'?undefined:'12',kind);
    }
  });
  test('resume '+operation+' does not read media if coordinate resolution destroys its player',async()=>{
    const f=fixture();f.onResolve(()=>f.invalidate('destroy'));
    assert.equal(await f.resume[operation](),null);
    assert.equal(f.reads(),0);assert.equal(f.projections(),0);
    assert.deepEqual(f.writes,[]);assert.deepEqual(f.seeks,[]);
  });
}

test('mapped resume restore stops before reading media if storage invalidates the mapping',async()=>{
  const f=fixture();f.onStorageRead(()=>f.invalidate('mapping'));
  assert.equal(await f.resume.restore(),null);
  assert.equal(f.reads(),0);assert.equal(f.projections(),0);
  assert.deepEqual(f.writes,[]);assert.deepEqual(f.seeks,[]);
});

test('resume still saves and restores a current content position',async()=>{
  const f=fixture();
  assert.equal(await f.resume.save(),20);assert.equal(f.values.get(key),'20');
  assert.equal(await f.resume.restore(),20);
  assert.deepEqual(f.writes,['20']);assert.deepEqual(f.seeks,[20]);
});
