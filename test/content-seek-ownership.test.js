import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planContentSeek} from '../src/content-time.js';
import {createVideoPlayer} from '../src/index.js';
import {createVideoResume} from '../src/resume.js';
import {createVideoHistory} from '../src/history.js';
import {createVideoPlaylist} from '../src/playlist.js';
import {createSegmentSkip,createVideoSegments} from '../src/segments.js';
import {createChapterNavigation,createVideoChapters} from '../src/chapters.js';
import {createStitchedTimeline,createStitchedContentCoordinates} from '../src/ads/ssai.js';

function fixture(timeline){
  const seeks=[],raw={currentTime:3,duration:20,paused:true,ended:false};
  const player={sourceRevision:0,capabilities:{timeline},getState:()=>raw,
    getTimeline:()=>({seekable:[[0,20]]}),seek:seconds=>{seeks.push(seconds)}};
  return {player,raw,seeks};
}

test('content seek planning stops before obsolete authorization after projection changes ownership',async()=>{
  for(const timeline of [false,true]){
    for(const invalidation of ['revision','mapping']){
      const {player,raw,seeks}=fixture(timeline);
      let mapping,authorized=0;
      const original={player,sourceRevision:0,project(state){
        if(invalidation==='revision')player.sourceRevision++;
        else mapping=null;
        return state;
      },resolveSeek(){authorized++;throw Error('obsolete authorization')}};
      mapping=original;
      const valid=()=>player.sourceRevision===0&&mapping===original;
      assert.equal(await planContentSeek(player,original,8,valid,state=>state===raw,false,true),null);
      assert.equal(authorized,0);
      assert.deepEqual(seeks,[]);
    }
  }
});

test('current content seek still authorizes once and uses the mapped position',async()=>{
  for(const timeline of [false,true]){
    const {player,raw,seeks}=fixture(timeline);
    const decisions=[];
    const mapping={player,sourceRevision:0,project:state=>state,
      resolveSeek(seconds,state){decisions.push([seconds,state]);return 12}};
    assert.equal(await planContentSeek(player,mapping,8,()=>true,state=>state===raw,false,true),12);
    assert.deepEqual(decisions,[[8,raw]]);
    assert.deepEqual(seeks,[12]);
  }
});

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function expectPendingRead(started,pending){
  // If a regression skips a required read, fail instead of awaiting a
  // gate that the operation can no longer reach.
  assert.equal(await Promise.race([started.promise.then(()=>true),pending.then(()=>false)]),true);
}
const rawState={currentTime:30,duration:100,paused:true,ended:false,live:false,loading:false,seeking:false};

async function dynamicFixture(kind,range){
  const seeks=[],calls=[],values=new Map();
  let reads=0,held=null,mapping;
  const provider={
    getState(){
      reads++;calls.push('state');
      if(held?.at===reads){held.started.resolve();return held.result.promise}
      return rawState;
    },
    subscribe:()=>()=>{},seek:time=>seeks.push(time),play(){},pause(){},loadSource(){}
  };
  const expose=value=>{provider.getTimeline=()=>{calls.push('timeline');return {buffered:[],seekable:value}}};
  if(range)expose(range);
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const createMapping=policy=>createStitchedContentCoordinates(player,createStitchedTimeline(100,[{id:'preroll',start:0,end:10}]),policy?{authorizeSeek:policy}:{});
  mapping=createMapping();
  const coordinates=()=>mapping;
  const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  let run,cleanup=()=>{},accepted,target;
  if(kind==='resume'){
    const resume=createVideoResume(player,{key:'a',storage,coordinates});
    await resume.save();run=()=>resume.restore();accepted=20;target=30;
  }else if(kind==='history'){
    const playlist=createVideoPlaylist(player,[{id:'a',source:{kind:'custom',src:'a'}}],{initialIndex:0});
    const history=createVideoHistory(player,playlist,{key:'show',storage,coordinates});
    const off=player.use(history.plugin);
    await new Promise(resolve=>setImmediate(resolve));
    await history.save();run=()=>history.restore();accepted=20;target=30;
    cleanup=()=>{off();playlist.destroy()};
  }else if(kind==='segment'){
    const skip=createSegmentSkip(player,createVideoSegments([{id:'intro',kind:'intro',start:10,end:30}]),{coordinates});
    run=()=>skip.skip('intro');accepted=true;target=40;cleanup=()=>skip.destroy();
  }else if(kind==='chapter'){
    const navigation=createChapterNavigation(player,createVideoChapters([{start:0,title:'Start'},{start:30,title:'Next'}]),{coordinates});
    run=()=>navigation.seek(30);accepted=true;target=40;cleanup=()=>navigation.destroy();
  }
  return {player,provider,calls,seeks,expose,accepted,target,rejected:accepted===true?false:null,run,
    replaceMapping(policy){mapping=createMapping(policy)},mapping:()=>mapping,clearMapping(){mapping=null},
    holdPlanningState(){
      held={at:reads+(kind==='chapter'?1:2),started:deferred(),result:deferred()};
      return held;
    },
    destroy(){cleanup();player.destroy()}
  };
}

for(const kind of ['resume','history','segment','chapter']){
  test(kind+' mapped seek requalifies ranges admitted while the fresh state is pending',async()=>{
    for(const inRange of [false,true]){
      const f=await dynamicFixture(kind);
      try{
        const hold=f.holdPlanningState(),pending=f.run();
        await expectPendingRead(hold.started,pending);
        f.expose(inRange?[[0,100]]:[[60,100]]);
        hold.result.resolve(rawState);
        assert.equal(await pending,inRange?f.accepted:f.rejected);
        assert.deepEqual(f.seeks,inRange?[f.target]:[]);
        assert.equal(f.calls.filter(call=>call==='timeline').length,1);
        assert.deepEqual(f.calls.slice(-2),['timeline','state'],'a newly admitted range needs a newer raw state');
      }finally{f.destroy()}
    }
  });

  test(kind+' mapped seek does not consult retired ranges after capability withdrawal',async()=>{
    const f=await dynamicFixture(kind,[[60,100]]);
    try{
      const hold=f.holdPlanningState(),pending=f.run();
      await expectPendingRead(hold.started,pending);
      delete f.provider.getTimeline;
      hold.result.resolve(rawState);
      assert.equal(await pending,f.accepted);
      assert.deepEqual(f.seeks,[f.target]);
      assert.equal(f.calls.filter(call=>call==='timeline').length,1);
    }finally{f.destroy()}
  });
}

test('retired mapped range errors do not own the result but current range errors propagate',async()=>{
  for(const retire of [false,true]){
    const f=await dynamicFixture('chapter');
    try{
      const started=deferred(),ranges=deferred(),failure=Error('range observation failed');
      f.provider.getTimeline=()=>{started.resolve();return ranges.promise};
      const pending=f.run();
      await expectPendingRead(started,pending);
      if(retire)delete f.provider.getTimeline;
      ranges.reject(failure);
      if(retire){
        assert.equal(await pending,true);
        assert.deepEqual(f.seeks,[f.target]);
      }else{
        await assert.rejects(pending,error=>error===failure);
        assert.deepEqual(f.seeks,[]);
      }
    }finally{f.destroy()}
  }
});

test('a range capability gained during mapped authorization cannot dispatch an unchecked seek',async()=>{
  const f=await dynamicFixture('chapter');
  try{
    let decisions=0;
    f.replaceMapping(()=>{decisions++;f.expose([[60,100]]);return true});
    assert.equal(await f.run(),false);
    assert.deepEqual(f.seeks,[]);
    assert.equal(decisions,1,'authorization must not be replayed');
    f.expose([[0,100]]);
    // The host can retry explicitly with the now-known timeline. Keep the
    // authoritative range available throughout this second request.
    f.replaceMapping(()=>true);
    assert.equal(await f.run(),true);
    assert.deepEqual(f.seeks,[f.target]);
  }finally{f.destroy()}
});

test('a newly admitted range read cannot revive an obsolete mapping',async()=>{
  const f=await dynamicFixture('chapter');
  try{
    const hold=f.holdPlanningState(),pending=f.run(),started=deferred(),ranges=deferred();
    await expectPendingRead(hold.started,pending);
    f.provider.getTimeline=()=>{started.resolve();return ranges.promise};
    hold.result.resolve(rawState);
    await expectPendingRead(started,pending);
    f.clearMapping();
    ranges.resolve({buffered:[],seekable:[[0,100]]});
    assert.equal(await pending,false);
    assert.deepEqual(f.seeks,[]);
  }finally{f.destroy()}
});

test('mapped range requalification is bounded if capability changes again',async()=>{
  const first=deferred(),second=deferred(),started=deferred(),seeks=[];
  let reads=0,rangeReads=0,decisions=0;
  const provider={
    getState(){reads++;if(reads===2)started.resolve();return reads===1?first.promise:second.promise},
    subscribe:()=>()=>{},seek:time=>seeks.push(time),play(){},pause(){}
  };
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const mapping={player,sourceRevision:0,project:state=>state,resolveSeek(time){decisions++;return time}};
  try{
    const pending=planContentSeek(player,mapping,40,()=>true,()=>true,false,true);
    provider.getTimeline=()=>{
      rangeReads++;
      delete provider.getTimeline; // Retire this sample before the next observation.
      return {buffered:[],seekable:[[0,100]]};
    };
    first.resolve(rawState);
    await expectPendingRead(started,pending);
    provider.getTimeline=()=>{rangeReads++;return {buffered:[],seekable:[[0,100]]}};
    second.resolve(rawState);
    assert.equal(await pending,null);
    assert.deepEqual({reads,rangeReads,decisions,seeks},{reads:2,rangeReads:1,decisions:0,seeks:[]});
  }finally{player.destroy()}
});

test('withdrawing a mapped timeline does not grant fallback to unconfirmed VOD',async()=>{
  const held=deferred(),started=deferred(),seeks=[];
  const provider={
    getTimeline:()=>({buffered:[],seekable:[[0,100]]}),
    getState(){started.resolve();return held.promise},subscribe:()=>()=>{},seek:time=>seeks.push(time),play(){},pause(){}
  };
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const mapping={player,sourceRevision:0,project:state=>state,resolveSeek:time=>time};
  try{
    const pending=planContentSeek(player,mapping,40,()=>true,()=>true,false,true);
    await expectPendingRead(started,pending);
    delete provider.getTimeline;
    held.resolve({...rawState,live:null});
    assert.equal(await pending,null);
    assert.deepEqual(seeks,[]);
  }finally{player.destroy()}
});
