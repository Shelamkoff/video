import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer,UnsupportedOperationError} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';

function eventTarget(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of listeners.get(name)??[])fn()}};
}
function media(){return {...eventTarget(),play(){},pause(){}}}

test('native audio choices remain stable on reorder and update only the selected track',async()=>{
  const tracks=Object.assign([
    {label:'English',language:'en',enabled:true},
    {label:'French',language:'fr',enabled:false}
  ],eventTarget());
  const video={...media(),audioTracks:tracks};
  const p=createVideoPlayer(createNativeProvider(video));
  const before=await p.getAudioTracks();
  tracks.reverse();
  await p.setAudioTrack(before[1].id);
  assert.equal((await p.getAudioTracks()).find(t=>t.active).language,'fr');
  assert.equal(before[0].active,true);
  assert.equal(Object.isFrozen(before[0]),true);
  await assert.rejects(p.setAudioTrack('missing'),RangeError);
  p.destroy();
});

test('native audio subscriptions are independent from subtitle subscriptions',()=>{
  const tracks=Object.assign([],eventTarget());
  const textTracks=Object.assign([],eventTarget());
  const p=createVideoPlayer(createNativeProvider({...media(),audioTracks:tracks,textTracks}));
  let count=0;p.subscribe(()=>count++);
  tracks.emit('change');textTracks.emit('change');assert.equal(count,2);
  p.destroy();tracks.emit('change');textTracks.emit('change');assert.equal(count,2);
});

test('unsupported audio selection is explicit and invalid ids do not reach adapters',async()=>{
  const p=createVideoPlayer(createNativeProvider(media()));
  assert.equal(p.capabilities.audioTracks,false);
  await assert.rejects(p.getAudioTracks(),UnsupportedOperationError);
  await assert.rejects(p.setAudioTrack(''),TypeError);
  await assert.rejects(p.setAudioTrack('valid'),UnsupportedOperationError);
  p.destroy();
});

test('HLS selects audio via engine and refuses removed audio track ids',async()=>{
  const engine={audioTracks:[{name:'English',lang:'en'},{name:'French',lang:'fr'}],audioTrack:0,levels:[],manualLevel:-1};
  const p=createVideoPlayer(createHlsProvider(media(),engine));
  const tracks=await p.getAudioTracks();
  await p.setAudioTrack(tracks[1].id);
  assert.equal(engine.audioTrack,1);
  engine.audioTracks.shift();
  await assert.rejects(p.setAudioTrack(tracks[0].id),RangeError);
  p.destroy();
});

test('Shaka identifies fresh audio descriptors by language and role, including same-language alternatives',async()=>{
  let selected='main';
  const tracks=[{label:'English',language:'en',roles:['main']},{label:'English commentary',language:'en',roles:['commentary']}];
  const engine={getAudioTracks:()=>tracks.map(t=>({...t,active:t.roles[0]===selected})),selectAudioTrack(track){selected=track.roles[0]}};
  const p=createVideoPlayer(createShakaProvider(media(),engine));
  const before=await p.getAudioTracks();
  tracks.reverse();
  await p.setAudioTrack(before[1].id);
  assert.equal(selected,'commentary');
  assert.equal((await p.getAudioTracks()).find(t=>t.active).id,before[1].id);
  p.destroy();
});


test('native audio selection preserves the latest nested command',async()=>{
  const tracks=Object.assign([
    {label:'English',language:'en',enabled:true},
    {label:'French',language:'fr',enabled:false},
    {label:'German',language:'de',enabled:false}
  ],eventTarget());
  const p=createVideoPlayer(createNativeProvider({...media(),audioTracks:tracks}));
  let nested,armed=true;
  try{
    const before=await p.getAudioTracks();
    let enabled=tracks[0].enabled;
    Object.defineProperty(tracks[0],'enabled',{
      get:()=>enabled,
      set(value){enabled=value;tracks.emit('change')}
    });
    p.subscribe(()=>{
      if(!armed)return;
      armed=false;
      nested=p.setAudioTrack(before[2].id);
    });
    await p.setAudioTrack(before[1].id);
    await nested;
    assert.ok(nested);
    assert.deepEqual((await p.getAudioTracks()).filter(t=>t.active).map(t=>t.id),[before[2].id]);
  }finally{p.destroy()}
});


function countedTrackList(){
  const listeners=new Map();
  return Object.assign([],{
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    count(){return [...listeners.values()].reduce((sum,set)=>sum+set.size,0)}
  });
}

for(const action of ['replace','remove']){
  test('native subscription releases its original track lists after '+action,()=>{
    const audio=countedTrackList(),text=countedTrackList();
    const nextAudio=countedTrackList(),nextText=countedTrackList();
    const video={...media(),audioTracks:audio,textTracks:text};
    const provider=createNativeProvider(video);
    let notifications=0;
    const unsubscribe=provider.subscribe(()=>notifications++);
    try{
      audio.emit('change');text.emit('change');
      assert.equal(notifications,2);
      assert.equal(audio.count(),3);
      assert.equal(text.count(),3);
      video.audioTracks=action==='replace'?nextAudio:null;
      video.textTracks=action==='replace'?nextText:null;
      unsubscribe();
      unsubscribe();
      assert.equal(audio.count(),0);
      assert.equal(text.count(),0);
      assert.equal(nextAudio.count(),0);
      assert.equal(nextText.count(),0);
      audio.emit('change');text.emit('change');video.emit('timeupdate');
      assert.equal(notifications,2);
    }finally{unsubscribe()}
  });
}
