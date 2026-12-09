import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
const unknownState={currentTime:null,duration:null,paused:null,ended:null,seeking:null,volume:null,muted:null,playbackRate:null,buffering:null,loading:null,live:null};
const unknownDiagnostics={width:null,height:null,renditionId:null,bitrateBps:null,bandwidthEstimateBps:null,totalVideoFrames:null,droppedVideoFrames:null,liveLatencySeconds:null,liveLatencyBasis:null,sdkTimeToFirstFrameSeconds:null};
const observations=[
  ['getState',{currentTime:80,duration:100,paused:false,ended:false,loading:false},unknownState],
  ['getPlaybackRates',[2,1],[]],
  ['getAudioTracks',[{id:'old',label:'Old audio',language:'en',active:true}],[]],
  ['getTextTracks',[{id:'old',label:'Old captions',language:'en',kind:'captions',active:true}],[]],
  ['getQualities',[{id:'old',label:'Old quality',active:true}],[]],
  ['getTimeline',{buffered:[[0,100]],seekable:[[0,100]]},{buffered:[],seekable:[]}],
  ['getPlaybackDiagnostics',{width:1920,height:1080,renditionId:'old'},unknownDiagnostics]
];
const descriptor=src=>({kind:'custom',src});
function fixture(extra={}){
  return createVideoPlayer({getState:()=>({}),play(){},pause(){},subscribe:()=>()=>{},loadSource(){},...extra});
}

for(const [name,value,fallback] of observations){
  test(name+' discards obsolete source observations, not current results or failures',async()=>{
    for(const action of ['replace','pending','reload','failed-load','destroy','stale-reject','stale-malformed','current-reject','current-value']){
      const wait=deferred(),loadGate=deferred(),failure=Error('read failed');
      let loadMode='normal',reads=0,inspected=0;
      const provider={
        getState:()=>({}),play(){},pause(){},subscribe:()=>()=>{},
        loadSource(){
          if(loadMode==='pending')return loadGate.promise;
          if(loadMode==='failed')throw Error('load failed');
        },
        [name](){assert.equal(this,provider);reads++;return wait.promise}
      };
      const player=createVideoPlayer(provider);
      let loading;
      try{
        if(action==='reload')await player.loadSource(descriptor('old'));
        const pending=player[name]().then(value=>({value}),error=>({error}));
        assert.equal(reads,1);
        if(action==='destroy')player.destroy();
        else if(action==='pending'){loadMode='pending';loading=player.loadSource(descriptor('new'))}
        else if(action==='reload')await player.reloadSource();
        else if(action==='failed-load'){
          loadMode='failed';
          await assert.rejects(player.loadSource(descriptor('new')),/load failed/);
        }else if(action!=='current-reject'&&action!=='current-value'){
          await player.loadSource(descriptor('new'));
        }
        if(action==='current-reject'||action==='stale-reject')wait.reject(failure);
        else if(action==='stale-malformed'){
          wait.resolve(new Proxy(value,{get(target,key,receiver){
            if(key!=='then'){inspected++;throw Error('obsolete data inspected')}
            return Reflect.get(target,key,receiver);
          }}));
        }else wait.resolve(value);
        const result=await pending;
        if(action==='current-reject')assert.equal(result.error,failure,action);
        else if(action==='current-value'){
          assert.equal(result.error,undefined,action);
          assert.notDeepEqual(result.value,fallback,action);
          assert.equal(Object.isFrozen(result.value),true);
        }else{
          assert.equal(result.error,undefined,action);
          const expected=action==='pending'&&name==='getState'?{...fallback,loading:true}:fallback;
          assert.deepEqual(result.value,expected,action);
          assert.equal(Object.isFrozen(result.value),true);
          assert.equal(inspected,0,action);
        }
        assert.equal(reads,1,action);
      }finally{
        loadGate.resolve();
        await loading;
        player.destroy();
      }
    }
  });
}

test('source replacement during normalization cannot publish a partially obsolete state',async()=>{
  let replacement;
  const player=fixture({getState(){return {
    get currentTime(){replacement=player.loadSource(descriptor('new'));return 80},
    duration:100,ended:false
  }}});
  try{
    assert.deepEqual(await player.getState(),{...unknownState,loading:true});
    await replacement;
    assert.equal(player.sourceRevision,1);
  }finally{player.destroy()}
});

test('obsolete normalization failures after destruction do not escape the read',async()=>{
  const failure=Error('obsolete normalization');
  const player=fixture({getQualities(){return [{
    get id(){player.destroy();throw failure},label:'Old quality',active:true
  }]}});
  assert.deepEqual(await player.getQualities(),[]);
  assert.equal(player.destroyed,true);
});

test('current malformed observations still reject rather than becoming empty snapshots',async()=>{
  const player=fixture({getState:()=>null,getQualities:()=>[{id:'invalid',label:'Invalid'}]});
  try{
    await assert.rejects(player.getState(),TypeError);
    await assert.rejects(player.getQualities(),TypeError);
  }finally{player.destroy()}
});
