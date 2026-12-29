import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createNativeProvider} from '../src/native.js';
import {createHlsProvider} from '../src/hls.js';
import {createShakaProvider} from '../src/shaka.js';

function boundary(){
  const listeners=new Map();
  return {
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()}
  };
}
function trackList(kind,writes){
  const prop=kind==='Text'?'mode':'enabled';
  const values=kind==='Text'?['showing','disabled']:[true,false];
  const list=[0,1,2].map(i=>{
    let value=values[i?1:0];
    const track={label:'Track '+i,language:'en',kind:'subtitles'};
    Object.defineProperty(track,prop,{
      configurable:true,get:()=>value,set(next){value=next;writes.push([i,next])}
    });
    return track;
  });
  return Object.assign(list,boundary());
}
function fixture(kind){
  const writes=[],replacementWrites=[];
  const field=kind.toLowerCase()+'Tracks';
  const list=trackList(kind,writes),replacement=trackList(kind,replacementWrites);
  const video={...boundary(),[field]:list,src:'/old.mp4',play(){},pause(){},load(){}};
  const provider=createNativeProvider(video),player=createVideoPlayer(provider);
  const get='get'+kind+'Tracks',set='set'+kind+'Track';
  return {writes,replacementWrites,field,list,replacement,video,provider,player,get,set};
}
function duringLookup(list,action){
  let armed=true;
  const first=list[0];
  Object.defineProperty(list,0,{get(){
    if(armed){armed=false;action()}
    return first;
  }});
}
const loadSource={kind:'native',src:'/replacement.mp4'};

for(const [kind,create] of [['hls',createHlsProvider],['shaka',createShakaProvider]]){
  test(`${kind} stops native audio selection on a direct engine source change`,async()=>{
    const writes=[],tracks=trackList('Audio',writes);
    const video={...boundary(),audioTracks:tracks,play(){},pause(){}};
    const replace=()=>{video.audioTracks=trackList('Audio',[])};
    const provider=create(video,{loadSource:replace,load:replace});
    const [,second]=provider.getAudioTracks();
    let loading;
    duringLookup(tracks,()=>{
      loading=provider.loadSource({kind,src:kind==='hls'?'/next.m3u8':'/next.mpd'});
    });
    provider.setAudioTrack(second.id);
    await loading;
    assert.notEqual(video.audioTracks,tracks);
    assert.deepEqual(writes,[]);
    const [,current]=provider.getAudioTracks();
    provider.setAudioTrack(current.id);
    assert.equal(provider.getAudioTracks()[1].active,true);
  });
}

for(const kind of ['Audio','Text']){
  test(`native ${kind} stops changing tracks when the first change closes the player`,async()=>{
    const f=fixture(kind);
    const [,second]=await f.player[f.get]();
    const prop=kind==='Text'?'mode':'enabled';
    const first=f.list[0],descriptor=Object.getOwnPropertyDescriptor(first,prop);
    Object.defineProperty(first,prop,{...descriptor,set(value){
      descriptor.set(value);
      f.list.emit('change');
    }});
    f.player.subscribe(()=>f.player.destroy());
    await f.player[f.set](second.id);
    assert.equal(f.player.destroyed,true);
    assert.deepEqual(f.writes,[[0,kind==='Text'?'disabled':false]]);
  });

  for(const action of ['replace','invalid']){
    test('native '+kind+' lookup preserves latest valid selection: '+action,async()=>{
      const f=fixture(kind);
      try{
        const choices=await f.player[f.get]();
        let nested;
        duringLookup(f.list,()=>f.list.emit('change'));
        f.player.subscribe(()=>{
          nested=action==='replace'?f.player[f.set](choices[2].id):assert.rejects(f.player[f.set]('missing'),RangeError);
        });
        await f.player[f.set](choices[1].id);
        await nested;
        assert.ok(nested);
        const wanted=action==='replace'?2:1;
        const values=kind==='Text'?['showing','disabled']:[true,false];
        assert.deepEqual(f.writes,[0,1,2].map(i=>[i,values[i===wanted?0:1]]));
        assert.deepEqual((await f.player[f.get]()).filter(track=>track.active).map(track=>track.id),[choices[wanted].id]);
      }finally{f.player.destroy()}
    });
  }

  for(const stage of ['lookup','write']){
    test('native '+kind+' selection stops after direct source replacement during '+stage,async()=>{
      const f=fixture(kind);
      try{
        const choices=await f.player[f.get]();
        const replace=()=>{
          // Public direct-provider loading is intentionally exercised here:
          // the outer controller independently rejects overlapping loads.
          f.provider.loadSource(loadSource);
          f.video[f.field]=f.replacement;
        };
        if(stage==='lookup')duringLookup(f.list,replace);
        else{
          const prop=kind==='Text'?'mode':'enabled';
          const descriptor=Object.getOwnPropertyDescriptor(f.list[0],prop);
          // Trigger a source load after the first real write. No later
          // writes from this operation may reach detached tracks.
          let armed=true;
          Object.defineProperty(f.list[0],prop,{...descriptor,
            set(value){descriptor.set(value);if(armed){armed=false;replace()}}
          });
        }
        await f.player[f.set](choices[1].id);
        assert.equal(f.video.src,loadSource.src);
        const inactive=kind==='Text'?'disabled':false;
        assert.deepEqual(f.writes,stage==='lookup'?[]:[[0,inactive]]);
        assert.deepEqual(f.replacementWrites,[]);
        const current=await f.player[f.get]();
        assert.equal(current[0].active,true);
        assert.ok(current.every(track=>!choices.some(old=>old.id===track.id)));
        await assert.rejects(f.player[f.set](choices[1].id),RangeError);
        await f.player[f.set](current[1].id);
        assert.equal((await f.player[f.get]())[1].active,true);
      }finally{f.player.destroy()}
    });
  }

  test('native '+kind+' obsolete lookup does not report a missing-track error after source replacement',async()=>{
    const f=fixture(kind);
    try{
      const before=await f.player[f.get]();
      // The requested track has disappeared from the old collection.
      f.list.pop();
      duringLookup(f.list,()=>{
        f.provider.loadSource(loadSource);
        f.video[f.field]=f.replacement;
      });
      await f.player[f.set](before[2].id);
      assert.equal(f.video.src,loadSource.src);
      assert.deepEqual(f.writes,[]);
      assert.deepEqual(f.replacementWrites,[]);
      // The same old identity must still reject a new, non-superseded command.
      await assert.rejects(f.player[f.set](before[2].id),RangeError);
    }finally{f.player.destroy()}
  });

  test('native '+kind+' choices and selection wait for managed replacement metadata',async()=>{
    const f=fixture(kind);
    Object.assign(f.video,{currentSrc:f.video.src,readyState:4,srcObject:null});
    try{
      const before=await f.player[f.get]();
      await f.player.loadSource(loadSource);
      assert.equal(f.player.sourceLoading,false);
      assert.deepEqual(await f.player[f.get](),[]);
      await assert.rejects(f.player[f.set](before[1].id),RangeError);
      if(kind==='Text')await assert.rejects(f.player[f.set](null),RangeError);
      assert.deepEqual(f.writes,[]);

      f.video.currentSrc=f.video.src;f.video.readyState=0;
      assert.deepEqual(await f.player[f.get](),[]);
      await assert.rejects(f.player[f.set](before[1].id),RangeError);
      assert.deepEqual(f.writes,[]);

      // Authored/retained track identities remain stable when their media is ready.
      f.video.readyState=1;
      assert.deepEqual((await f.player[f.get]()).map(track=>track.id),before.map(track=>track.id));
      f.video[f.field]=f.replacement;
      const after=await f.player[f.get]();
      assert.ok(after.every(choice=>before.every(old=>old.id!==choice.id)));
      await f.player[f.set](after[1].id);
      assert.equal((await f.player[f.get]())[1].active,true);
      assert.deepEqual(f.writes,[]);
    }finally{f.player.destroy()}
  });

  test('native '+kind+' track object identity survives a managed load that retains the list',async()=>{
    const f=fixture(kind);
    try{
      const before=await f.player[f.get]();
      await f.player.loadSource(loadSource);
      assert.deepEqual((await f.player[f.get]()).map(track=>track.id),before.map(track=>track.id));
      await f.player[f.set](before[2].id);
      assert.equal((await f.player[f.get]())[2].active,true);
    }finally{f.player.destroy()}
  });

  test('native '+kind+' selection is not superseded by an invalid direct source request',async()=>{
    const f=fixture(kind);
    try{
      const choices=await f.player[f.get]();
      duringLookup(f.list,()=>assert.throws(()=>f.provider.loadSource({kind:'hls',src:'/wrong.m3u8'}),TypeError));
      await f.player[f.set](choices[1].id);
      assert.equal(f.video.src,'/old.mp4');
      assert.equal((await f.player[f.get]())[1].active,true);
    }finally{f.player.destroy()}
  });
}

test('native text disable supersedes selection during the initial lookup',async()=>{
  const f=fixture('Text');
  try{
    const choices=await f.player.getTextTracks();
    let nested;
    duringLookup(f.list,()=>f.list.emit('change'));
    f.player.subscribe(()=>{nested=f.player.setTextTrack(null)});
    await f.player.setTextTrack(choices[1].id);
    await nested;
    assert.ok(nested);
    assert.deepEqual(f.writes,[[0,'disabled'],[1,'disabled'],[2,'disabled']]);
    assert.deepEqual((await f.player.getTextTracks()).filter(track=>track.active),[]);
  }finally{f.player.destroy()}
});

test('native audio and text admissions remain independent',async()=>{
  const audioWrites=[],textWrites=[];
  const audio=trackList('Audio',audioWrites),text=trackList('Text',textWrites);
  const video={...boundary(),audioTracks:audio,textTracks:text,play(){},pause(){}};
  const player=createVideoPlayer(createNativeProvider(video));
  try{
    const a=await player.getAudioTracks(),t=await player.getTextTracks();
    let nested;
    duringLookup(audio,()=>audio.emit('change'));
    player.subscribe(()=>{nested=player.setTextTrack(t[2].id)});
    await player.setAudioTrack(a[1].id);
    await nested;
    assert.ok(nested);
    assert.equal((await player.getAudioTracks())[1].active,true);
    assert.equal((await player.getTextTracks())[2].active,true);
    assert.deepEqual(audioWrites,[[0,false],[1,true],[2,false]]);
    assert.deepEqual(textWrites,[[0,'disabled'],[1,'disabled'],[2,'showing']]);
  }finally{player.destroy()}
});
