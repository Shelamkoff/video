import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVideoCollection} from '../src/collection.js';
import {createVideoSeries} from '../src/series.js';
import {createAutoAdvancePlugin} from '../src/plugins/auto-advance.js';
import {PlaylistDestroyedError} from '../src/playlist.js';

const item=id=>({id,title:id,source:{kind:'custom',src:id},poster:'/poster/'+id});
const input=()=>({id:'catalog',groups:[{id:'one',items:[item('a'),item('b')]},{id:'empty',items:[]},{id:'two',items:[item('c')]}]});
const seriesInput=()=>({id:'show',seasons:[
  {id:'one',number:1,episodes:[{...item('a'),number:1},{...item('b'),number:2}]},
  {id:'two',number:2,episodes:[{...item('c'),number:1}]}
]});
function fixture(load){
  const calls=[],listeners=new Set();
  let ended=false,plays=0;
  const emit=()=>{for(const listener of listeners)listener()};
  const player=createVideoPlayer({getState:()=>({ended}),subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    play(){plays++},pause(){},loadSource(source){calls.push(source.src);ended=false;emit();return load?.(source)}});
  return {player,calls,plays:()=>plays,end(){ended=true;emit()}};
}
async function flush(){for(let i=0;i<48;i++)await Promise.resolve()}

test('collection adopts existing media and navigates ordered groups, skipping empty groups',async()=>{
  const f=fixture(),data=input(),list=createVideoCollection(f.player,data,{initialItemId:'a'});
  data.groups[0].items[0].source.src='changed';
  assert.equal(list.getState().currentItem.source.src,'a');
  assert.equal(Object.isFrozen(list.getState().collection.groups[0].items),true);
  assert.equal(Object.isFrozen(list.getState().currentItem.source),true);
  assert.deepEqual(f.calls,[]);
  await list.next();assert.equal(list.getState().currentItem.id,'b');
  await list.selectGroup('one');assert.deepEqual(f.calls,['b']);
  await assert.rejects(list.selectGroup('empty'),RangeError);
  await list.next({play:true});assert.equal(list.getState().currentGroup.id,'two');
  assert.equal(f.plays(),1);
  await list.previous();assert.equal(list.getState().currentItem.id,'b');
  assert.deepEqual(f.calls,['b','c','b']);
  list.destroy();f.player.destroy();
});

test('collection projects pending selection, serialized navigation and failed loads',async()=>{
  let resolve;
  const wait=new Promise(r=>{resolve=r});
  const f=fixture(source=>source.src==='b'?wait:source.src==='c'?Promise.reject(Error('load failed')):undefined);
  const list=createVideoCollection(f.player,input(),{initialItemId:'a'});
  const snapshots=[];
  const off=list.subscribe(state=>snapshots.push([state.currentItem?.id,state.pendingItem?.id]));
  const first=list.next(),second=list.next();
  assert.equal(list.getState().pendingGroup.id,'one');
  assert.equal(list.getState().pendingItem.id,'b');
  const failure=assert.rejects(second,/load failed/);
  resolve();await first;await failure;
  assert.equal(list.getState().currentItem,null);
  assert.equal(list.getState().pendingItem,null);
  assert.deepEqual(snapshots,[['a','b'],['b',undefined],['b','c'],[undefined,undefined]]);
  off();list.destroy();f.player.destroy();
});

for(const kind of ['collection','series']){
  for(const requested of ['two','one']){
    test(kind+' resolves queued group selection against the committed item: '+requested,async()=>{
      let release;
      const wait=new Promise(resolve=>{release=resolve});
      const f=fixture(source=>source.src==='d'?wait:undefined);
      const data={id:'catalog',groups:[{id:'one',items:[item('a'),item('b')]},{id:'two',items:[item('c'),item('d')]}]};
      const list=kind==='collection'
        ?createVideoCollection(f.player,data,{initialItemId:'b'})
        :createVideoSeries(f.player,{id:data.id,seasons:data.groups.map((group,index)=>({
          id:group.id,number:index+1,episodes:group.items.map((entry,index)=>({...entry,number:index+1}))
        }))},{initialItemId:'b'});
      const selectItem=kind==='collection'?list.selectItem:list.selectEpisode;
      const selectGroup=kind==='collection'?list.selectGroup:list.selectSeason;
      try{
        const pending=selectItem('d');
        const queued=selectGroup(requested);
        assert.equal(list.getState().pendingItem.id,'d');
        assert.deepEqual(f.calls,['d']);
        release();
        assert.equal((await pending).currentItem.id,'d');
        const result=await queued;
        assert.equal(result.currentItem.id,requested==='two'?'d':'a');
        assert.deepEqual(f.calls,requested==='two'?['d']:['d','a']);
      }finally{list.destroy();f.player.destroy()}
    });
  }
}

test('queued group selection preserves revision guards and pre-admission cancellation',async()=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve});
  const f=fixture(source=>source.src==='b'?wait:undefined);
  const list=createVideoCollection(f.player,input(),{initialItemId:'a'});
  const controller=new AbortController();
  try{
    const pending=list.selectItem('b');
    const obsolete=list.selectGroup('two',{expectedRevision:0});
    const cancelled=list.selectGroup('two',{signal:controller.signal});
    controller.abort();release();await pending;
    assert.equal((await obsolete).currentItem.id,'b');
    assert.equal((await cancelled).currentItem.id,'b');
    assert.deepEqual(f.calls,['b']);
  }finally{list.destroy();f.player.destroy()}
});

test('collection rejects ambiguous identities and invalid selection without loading',async()=>{
  const f=fixture();
  const data=input();
  assert.throws(()=>createVideoCollection(f.player,{...data,groups:[data.groups[0],data.groups[0]]}),TypeError);
  assert.throws(()=>createVideoCollection(f.player,{...data,groups:[data.groups[0],{id:'new',items:[item('a')]}]}),TypeError);
  assert.throws(()=>createVideoCollection(f.player,input(),{initialItemId:'unknown'}),RangeError);
  const list=createVideoCollection(f.player,input());
  await assert.rejects(list.selectItem('unknown'),RangeError);
  await assert.rejects(list.selectGroup('unknown'),RangeError);
  assert.throws(()=>list.subscribe(null),TypeError);
  assert.deepEqual(f.calls,[]);
  list.destroy();await assert.rejects(list.next(),PlaylistDestroyedError);
  f.player.destroy();
});

test('collection validates public metadata before navigation and normalizes omitted titles and poster',()=>{
  const f=fixture();
  const valid={id:'catalog',groups:[{id:'one',items:[{id:'a',source:{kind:'custom',src:'a'}}]}]};
  try{
    for(const malformed of [
      null,{...valid,groups:null},{...valid,id:''},{...valid,title:3},
      {...valid,groups:[{id:' ',items:[]}]},
      {...valid,groups:[{id:'one',items:null}]},
      {...valid,groups:[{id:'one',title:false,items:[]}]},
      {...valid,groups:[{id:'one',items:[{...valid.groups[0].items[0],poster:12}]}]}
    ])assert.throws(()=>createVideoCollection(f.player,malformed),TypeError);
    const list=createVideoCollection(f.player,valid,{initialItemId:'a'});
    const {collection,currentGroup,currentItem}=list.getState();
    assert.equal(collection.title,'');assert.equal(currentGroup.title,'');
    assert.equal(currentItem.title,'');assert.equal(currentItem.poster,null);
    assert.deepEqual(f.calls,[]);
    list.destroy();
  }finally{f.player.destroy()}
});

test('collection routes throwing navigation observers to its configured error callback',async()=>{
  const f=fixture(),failure=Error('collection observer failed'),reports=[];
  const list=createVideoCollection(f.player,input(),{initialItemId:'a',onListenerError:error=>reports.push(error)});
  list.subscribe(()=>{throw failure});
  try{
    assert.equal((await list.next()).currentItem.id,'b');
    assert.deepEqual(f.calls,['b']);
    assert.ok(reports.length>=1&&reports.every(error=>error===failure));
  }finally{list.destroy();f.player.destroy()}
});

test('series supplies season and episode projections and reuses playlist auto-advance',async()=>{
  const f=fixture(),data=seriesInput(),series=createVideoSeries(f.player,data,{initialItemId:'b'});
  data.seasons[0].episodes[1].number=99;
  assert.equal(series.getCurrentEpisode().number,2);
  assert.equal(series.getCurrentSeason().number,1);
  assert.equal(Object.isFrozen(series.getState().series.seasons[0].episodes[0]),true);
  const off=f.player.use(createAutoAdvancePlugin(series,{play:false}));
  await flush();f.end();await flush();
  assert.equal(series.getCurrentSeason().number,2);
  assert.equal(series.getCurrentEpisode().id,'c');
  assert.deepEqual(f.calls,['c']);
  off();
  assert.equal((await series.previousEpisode()).currentEpisode.id,'b');
  assert.equal((await series.selectSeason('two')).currentEpisode.id,'c');
  assert.equal((await series.selectEpisode('a')).currentEpisode.id,'a');
  series.destroy();f.player.destroy();
});

test('series rejects duplicate season and episode numbers, permits specials season zero',()=>{
  const f=fixture(),data=seriesInput();
  assert.throws(()=>createVideoSeries(f.player,{...data,seasons:[...data.seasons,{id:'three',number:1,episodes:[]}]}),TypeError);
  data.seasons[0].episodes[1].number=1;
  assert.throws(()=>createVideoSeries(f.player,data),TypeError);
  data.seasons[0].episodes[1].number=0;
  assert.throws(()=>createVideoSeries(f.player,data),RangeError);
  const list=createVideoSeries(f.player,{id:'specials',seasons:[{id:'specials',number:0,episodes:[]}]});
  assert.equal(list.getState().series.seasons[0].number,0);
  list.destroy();f.player.destroy();
});
