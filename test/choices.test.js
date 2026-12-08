import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';

function player(extra={}){
  return createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},...extra});
}
const quality={id:'auto',label:'Automatic',active:true};
const audio={id:'en',label:'',language:'',active:false};
const textTrack={id:'fr',label:'French',language:'fr',kind:'subtitles',active:true};
const cases=[
  ['getQualities',quality],['getAudioTracks',audio],['getTextTracks',textTrack]
];

test('choice snapshots are deeply immutable, preserve provider order and remove foreign fields',async()=>{
  for(const [method,item] of cases){
    const first={...item,id:' second ',foreign:{secret:1}};
    const second={...item,id:'first',active:false};
    const values=[first,second];
    const p=player({[method]:()=>values});
    const result=await p[method]();
    assert.deepEqual(result,[{...item,id:' second '},{...item,id:'first',active:false}]);
    assert.ok(Object.isFrozen(result)&&result.every(Object.isFrozen));
    first.label='changed';values.reverse();
    assert.equal(result[0].id,' second ');
    assert.equal(result[0].label,item.label);
    p.destroy();
  }
});

test('choice lists reject duplicate or malformed identifiers and fields',async()=>{
  for(const [method,item] of cases){
    const invalid=[null,{},'not an array',[null],[{...item,id:''}],[{...item,id:'  '}],[{...item,id:1}],[{...item,label:undefined}],[{...item,active:0}],[item,{...item}]];
    if(method!=='getQualities')invalid.push([{...item,language:null}]);
    if(method==='getTextTracks')invalid.push([{...item,kind:'metadata'}]);
    for(const result of invalid){
      const p=player({[method]:()=>result});
      await assert.rejects(p[method](),TypeError);
      p.destroy();
    }
  }
});

test('playback rates normalize valid observations and reject invalid entries',async()=>{
  const values=[2,.5,1,1,1.25,2];
  const p=player({getPlaybackRates:()=>values});
  const result=await p.getPlaybackRates();
  assert.deepEqual(result,[.5,1,1.25,2]);
  assert.ok(Object.isFrozen(result));
  values.push(3);
  assert.deepEqual(result,[.5,1,1.25,2]);
  p.destroy();
  for(const rates of [[0],[-1],[NaN],[Infinity],['1'],[null]]){
    const p=player({getPlaybackRates:()=>rates});
    await assert.rejects(p.getPlaybackRates(),RangeError);
    p.destroy();
  }
  const invalid=player({getPlaybackRates:()=> '1.5'});
  await assert.rejects(invalid.getPlaybackRates(),TypeError);
  invalid.destroy();
});

test('blank selection ids never reach the provider and opaque ids are preserved exactly',async()=>{
  const calls=[];
  const p=player({setQuality:id=>calls.push(['quality',id]),setAudioTrack:id=>calls.push(['audio',id]),setTextTrack:id=>calls.push(['text',id])});
  for(const method of ['setQuality','setAudioTrack','setTextTrack']){
    for(const id of ['','  ','\t',undefined,42])await assert.rejects(p[method](id),TypeError);
  }
  await p.setQuality(' quality ');await p.setAudioTrack(' audio ');await p.setTextTrack(' text ');await p.setTextTrack(null);
  assert.deepEqual(calls,[['quality',' quality '],['audio',' audio '],['text',' text '],['text',null]]);
  p.destroy();
});
