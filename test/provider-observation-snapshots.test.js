import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';

function fixture(extra={}){
  return createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},...extra});
}
function changing(object,name,first,later){
  let reads=0;
  Object.defineProperty(object,name,{get(){return ++reads===1?first:later}});
  return ()=>reads;
}

for(const method of ['getAudioTracks','getTextTracks']){
  test(method+' publishes the same validated language it observed',async()=>{
    const track={id:'track',label:'English',active:true,kind:'captions'};
    const reads=changing(track,'language','en',{invalid:true});
    const p=fixture({[method]:()=>[track]});
    try{
      const result=await p[method]();
      assert.equal(result[0].language,'en');
      assert.equal(reads(),1);
      assert.equal(Object.isFrozen(result[0]),true);
    }finally{p.destroy()}
  });
}

test('text track snapshots preserve the validated kind for captions and subtitles',async()=>{
  for(const kind of ['captions','subtitles']){
    const track={id:'track',label:'English',active:true,language:'en'};
    const reads=changing(track,'kind',kind,'metadata');
    const p=fixture({getTextTracks:()=>[track]});
    try{
      assert.equal((await p.getTextTracks())[0].kind,kind);
      assert.equal(reads(),1);
    }finally{p.destroy()}
  }
});

test('native-independent state normalization derives live status from the observed duration',async()=>{
  for(const [duration,later,live] of [[100,Infinity,null],[Infinity,100,true]]){
    const state={currentTime:10},reads=changing(state,'duration',duration,later);
    const p=fixture({getState:()=>state});
    try{
      const value=await p.getState();
      assert.equal(value.duration,duration);
      assert.equal(value.live,live);
      assert.equal(reads(),1);
    }finally{p.destroy()}
  }
});

test('playback error codes are converted from a single observed SDK value',()=>{
  let notify;
  const p=fixture({subscribeErrors(fn){notify=fn;return()=>{}}});
  const errors=[];
  try{
    p.subscribeErrors(error=>errors.push(error));
    for(const [code,later,expected] of [[19,{},'19'],['network',null,'network'],[NaN,17,'error']]){
      const raw={provider:'custom',message:'Playback failed',fatal:false};
      const reads=changing(raw,'code',code,later);
      notify(raw);
      assert.equal(errors.at(-1).code,expected);
      assert.equal(reads(),1);
      assert.equal(Object.isFrozen(errors.at(-1)),true);
    }
    assert.equal(errors.length,3);
  }finally{p.destroy()}
});

test('diagnostics retain the validated rendition identity and latency basis',async()=>{
  for(const basis of ['live-edge','capture-to-display']){
    const raw={width:1920,height:1080,liveLatencySeconds:3};
    const identityReads=changing(raw,'renditionId','video-1',{invalid:true});
    const basisReads=changing(raw,'liveLatencyBasis',basis,'unrecognized');
    const p=fixture({getPlaybackDiagnostics:()=>raw});
    try{
      const value=await p.getPlaybackDiagnostics();
      assert.equal(value.renditionId,'video-1');
      assert.equal(value.liveLatencyBasis,basis);
      assert.equal(value.liveLatencySeconds,3);
      assert.equal(identityReads(),1);
      assert.equal(basisReads(),1);
      assert.equal(Object.isFrozen(value),true);
    }finally{p.destroy()}
  }
});
