import {test} from 'node:test';
import assert from 'node:assert/strict';
import { createVideoPlayer } from '../src/index.js';
import { createShakaProvider } from '../src/shaka.js';

function events(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of listeners.get(name)??[])fn()}};
}
function fixture(){
  const video={...events(),src:'blob:borrowed',play(){},pause(){},load(){throw Error('wrong source owner')}};
  const variants=[
    {id:1,active:true,height:360,bandwidth:400000,audioId:4},
    {id:2,active:false,height:720,bandwidth:1500000,audioId:4},
    {id:3,active:false,height:1080,bandwidth:3000000,audioId:7}
  ];
  const tracks=[{id:1,active:false,language:'en',label:null,kind:'caption'},{id:2,active:false,language:'fr',label:'French',kind:'subtitle'}];
  let automatic=true;
  const engine={...events(),getVariantTracks:()=>variants.map(t=>({...t})),getTextTracks:()=>tracks.map(t=>({...t})),
    getConfiguration:()=>({abr:{enabled:automatic}}),configure(path,value){assert.equal(path,'abr.enabled');automatic=value;return true},
    selectVariantTrack(track){for(const item of variants)item.active=item.id===track.id},
    selectTextTrack(track){for(const item of tracks)item.active=item.id===track?.id},
    async load(url){this.url=url},
    destroy(){throw Error('borrowed engine must not be destroyed')}
  };
  return {video,engine,variants,tracks};
}

test('Shaka uses its engine for source loads and rejects stale quality ids',async()=>{
  const {video,engine}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const old=(await player.getQualities())[1].id;
  await player.loadSource({kind:'shaka',src:'/manifest.mpd'});
  assert.equal(engine.url,'/manifest.mpd');
  assert.equal(video.src,'blob:borrowed');
  await assert.rejects(player.setQuality(old),RangeError);
  await assert.rejects(player.loadSource({kind:'native',src:'/movie.mp4'}),TypeError);
  player.destroy();
});

test('manual video quality never switches audio stream and auto restores ABR',async()=>{
  const {video,engine,variants}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const qualities=await player.getQualities();
  assert.equal(qualities.length,3);
  assert.equal(qualities[0].active,true);
  assert.equal(qualities[2].label,'720p · 1.5 Mbps');
  await player.setQuality(qualities[2].id);
  assert.equal(variants.find(t=>t.active).audioId,4);
  assert.equal((await player.getQualities())[2].active,true);
  await player.setQuality('auto');
  assert.equal((await player.getQualities())[0].active,true);
  player.destroy();
});

test('Shaka text selection normalizes caption kind and disables subtitles',async()=>{
  const {video,engine}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const tracks=await player.getTextTracks();
  assert.equal(tracks[0].kind,'captions');
  assert.equal(tracks[0].label,'en');
  await player.setTextTrack(tracks[1].id);
  assert.equal((await player.getTextTracks())[1].active,true);
  await player.setTextTrack(null);
  assert.equal((await player.getTextTracks()).some(t=>t.active),false);
  player.destroy();
});

test('Shaka subscriptions release both native and engine events without destroying borrowed engine',()=>{
  const {video,engine}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  let count=0;
  player.subscribe(()=>count++);
  video.emit('timeupdate');
  engine.emit('trackschanged');
  assert.equal(count,2);
  player.destroy();
  engine.emit('variantchanged');
  video.emit('timeupdate');
  assert.equal(count,2);
});

test('Shaka rejected configuration does not silently select quality',async()=>{
  const {video,engine,variants}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const qualities=await player.getQualities();
  engine.configure=()=>false;
  await assert.rejects(player.setQuality(qualities[2].id),/configuration/);
  assert.equal(variants[0].active,true);
  player.destroy();
});


test('Shaka live fallback uses only valid SDK ranges and preserves native fallback without an SDK classification',async()=>{
  const {video,engine}=fixture();
  const ranges=items=>({length:items.length,start:i=>items[i][0],end:i=>items[i][1]});
  Object.assign(video,{duration:Infinity,currentTime:10,paused:false,ended:false,readyState:2,buffered:ranges([[5,15]]),seekable:ranges([[5,20]])});
  const player=createVideoPlayer(createShakaProvider(video,engine));
  assert.equal((await player.getState()).live,true);
  assert.equal((await player.getState()).buffering,true);
  await player.goLive();
  assert.equal(video.currentTime,20);
  engine.isLive=()=>true;
  engine.isBuffering=()=>false;
  engine.seekRange=()=>({start:100,end:160});
  assert.equal((await player.getState()).buffering,false);
  assert.deepEqual((await player.getTimeline()).seekable,[[100,160]]);
  await player.goLive();
  assert.equal(video.currentTime,160);
  for(const [start,end] of [[NaN,160],[100,Infinity],[-1,160],[100,100],[120,100]]){
    engine.seekRange=()=>({start,end});
    assert.deepEqual((await player.getTimeline()).seekable,[]);
    await assert.rejects(player.goLive(),RangeError);
    assert.equal(video.currentTime,160);
  }
  delete engine.seekRange;
  await assert.rejects(player.goLive(),RangeError);
  engine.isLive=()=>false;
  video.duration=0;
  assert.equal((await player.getState()).live,null);
  await assert.rejects(player.goLive(),RangeError);
  player.destroy();
});

test('Shaka quality choices do not infer missing audio identity and exclude audio-only variants',async()=>{
  const {video,engine,variants}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  variants[0].active=false;
  assert.deepEqual(await player.getQualities(),[{id:'auto',label:'Auto',active:true}]);
  variants[0].active=true;
  delete variants[0].audioId;
  variants[0].bandwidth=0;
  variants.push({id:4,active:false,height:0,audioId:4});
  const choices=await player.getQualities();
  assert.equal(choices.length,2);
  assert.equal(choices[1].label,'360p');
  let selected=0;
  engine.selectVariantTrack=()=>{selected++};
  engine.configure=()=>false;
  await assert.rejects(player.setQuality('auto'),/automatic quality configuration/);
  assert.equal(selected,0);
  player.destroy();
});

test('Shaka exposes both explicitly audio-free renditions without admitting unknown or muxed audio',async()=>{
  const {video,engine,variants}=fixture();
  const silent={audioId:null,audioCodec:null,audioMimeType:null};
  variants.splice(0,variants.length,
    {id:1,active:true,height:180,bandwidth:250000,...silent},
    {id:2,active:false,height:270,bandwidth:600000,...silent},
    {id:3,active:false,height:360,bandwidth:900000,audioId:null},
    {id:4,active:false,height:720,bandwidth:1500000,...silent,audioCodec:'mp4a.40.2'},
    {id:5,active:false,height:1080,bandwidth:3000000,...silent,audioMimeType:'video/mp4'},
    {id:6,active:false,height:480,bandwidth:1000000,...silent,audioMimeType:undefined},
    {id:7,active:false,height:600,bandwidth:1100000,...silent,audioId:4},
    {id:8,active:false,height:0,bandwidth:100000,...silent},
    {id:9,active:false,height:540,bandwidth:1050000,...silent,audioId:undefined},
    {id:10,active:false,height:900,bandwidth:2500000,...silent,audioCodec:undefined}
  );
  const player=createVideoPlayer(createShakaProvider(video,engine));
  try{
    const choices=await player.getQualities();
    assert.deepEqual(choices.map(q=>q.label),['Auto','180p · 0.25 Mbps','270p · 0.6 Mbps']);
    await player.setQuality(choices[2].id);
    assert.equal(variants.find(t=>t.active).id,2);
    assert.deepEqual((await player.getQualities()).filter(q=>q.active).map(q=>q.id),[choices[2].id]);
    await player.setQuality(choices[1].id);
    assert.equal(variants.find(t=>t.active).id,1);
    await player.setQuality('auto');
    assert.equal((await player.getQualities())[0].active,true);
    // A muxed/unknown current track may not gain access to silent choices.
    for(const id of [3,4,5,6,7,9,10]){
      for(const variant of variants)variant.active=variant.id===id;
      assert.equal((await player.getQualities()).length,2);
      await assert.rejects(player.setQuality(choices[2].id),RangeError);
      assert.equal(variants.find(t=>t.active).id,id);
    }
    await player.loadSource({kind:'shaka',src:'/next.mpd'});
    await assert.rejects(player.setQuality(choices[1].id),RangeError);
  }finally{player.destroy()}
});

test('Shaka audio identity preserves roles and deduplicates fresh descriptors',async()=>{
  const {video,engine}=fixture();
  const first={id:undefined,language:'en',label:'English',roles:['main','alternate'],active:false};
  const duplicate={...first,roles:['alternate','main'],active:true};
  const description={language:'en',label:'English',roles:['description'],active:false};
  const unknown={active:false};
  let selected;
  engine.getAudioTracks=()=>[first,duplicate,description,unknown].map(track=>({...track}));
  engine.selectAudioTrack=track=>{selected=track};
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const choices=await player.getAudioTracks();
  assert.equal(choices.length,3);
  assert.equal(choices[0].active,true);
  assert.equal(choices[2].label,'Audio');
  assert.equal(choices[2].language,'');
  await player.setAudioTrack(choices[1].id);
  assert.deepEqual(selected.roles,['description']);
  await assert.rejects(player.setAudioTrack('missing'),RangeError);
  await player.loadSource({kind:'shaka',src:'/next.mpd'});
  await assert.rejects(player.setAudioTrack(choices[1].id),RangeError);
  player.destroy();
});

test('Shaka explicit text visibility is respected independently from selection',async()=>{
  const {video,engine,tracks}=fixture();
  tracks[0].active=true;
  let visible=false;
  engine.isTextTrackVisible=()=>visible;
  engine.setTextTrackVisibility=value=>{visible=value};
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const choices=await player.getTextTracks();
  assert.equal(choices[0].active,false);
  await player.setTextTrack(choices[0].id);
  assert.equal(visible,true);
  assert.equal((await player.getTextTracks())[0].active,true);
  await player.setTextTrack(null);
  assert.equal(visible,false);
  assert.equal(tracks[0].active,true);
  assert.equal((await player.getTextTracks())[0].active,false);
  await assert.rejects(player.setTextTrack('missing'),RangeError);
  player.destroy();
});


for(const action of ['audio-change','removed','fresh']){
  test('Shaka revalidates manual quality after ABR configuration: '+action,async()=>{
    const {video,engine,variants}=fixture();
    const configure=engine.configure.bind(engine);
    let version=0;
    const selected=[];
    engine.getVariantTracks=()=>variants.map(track=>({...track,version}));
    engine.configure=(path,value)=>{
      const result=configure(path,value);
      version++;
      if(!value&&action==='audio-change'){
        for(const track of variants)track.active=track.id===3;
      }else if(!value&&action==='removed')variants.splice(1,1);
      return result;
    };
    const select=engine.selectVariantTrack.bind(engine);
    engine.selectVariantTrack=track=>{selected.push(track);select(track)};
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const id=(await player.getQualities())[2].id;
      if(action==='fresh'){
        await player.setQuality(id);
        assert.equal(selected.length,1);
        assert.equal(selected[0].version,1);
        assert.equal(selected[0].id,2);
        assert.equal(variants.find(track=>track.active).audioId,4);
        assert.equal((await player.getQualities())[0].active,false);
      }else{
        await assert.rejects(player.setQuality(id),RangeError);
        assert.deepEqual(selected,[]);
        assert.equal((await player.getQualities())[0].active,true);
        assert.equal(variants.find(track=>track.active).id,action==='audio-change'?3:1);
      }
    }finally{player.destroy()}
  });
}


for(const automatic of [true,false]){
  test('Shaka rejected manual selection preserves the previous ABR mode: '+automatic,async()=>{
    const {video,engine}=fixture();
    engine.configure('abr.enabled',automatic);
    const failure=new Error('Variant selection failed');
    engine.selectVariantTrack=()=>{throw failure};
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const id=(await player.getQualities())[2].id;
      await assert.rejects(player.setQuality(id),error=>error===failure);
      assert.equal((await player.getQualities())[0].active,automatic);
    }finally{player.destroy()}
  });
}

test('Shaka reports both the rejected variant and rejected ABR restoration',async()=>{
  const {video,engine}=fixture();
  const configure=engine.configure.bind(engine);
  const failure=new Error('Variant unavailable');
  engine.configure=(path,value)=>value?false:configure(path,value);
  engine.selectVariantTrack=()=>{throw failure};
  const player=createVideoPlayer(createShakaProvider(video,engine));
  try{
    const id=(await player.getQualities())[2].id;
    await assert.rejects(player.setQuality(id),error=>{
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0],failure);
      assert.match(error.errors[1].message,/restoring automatic quality/);
      return true;
    });
  }finally{player.destroy()}
});

test('Shaka failure does not restore ABR over a newer acknowledged manual selection',async()=>{
  const {video,engine,variants}=fixture();
  variants[2].audioId=4;
  const select=engine.selectVariantTrack.bind(engine),failure=new Error('Retired manual selection');
  const player=createVideoPlayer(createShakaProvider(video,engine));
  try{
    const choices=await player.getQualities();
    let newer;
    engine.selectVariantTrack=track=>{
      if(track.id===2){newer=player.setQuality(choices[3].id);throw failure}
      select(track);
    };
    await assert.rejects(player.setQuality(choices[2].id),error=>error===failure);
    await newer;
    assert.equal((await player.getQualities())[0].active,false);
    assert.equal(variants.find(track=>track.active).id,3);
  }finally{player.destroy()}
});

for(const action of ['disable','replace']){
  test('Shaka preserves latest text visibility after nested selection: '+action,async()=>{
    const {video,engine,tracks}=fixture();
    let visible=false,nested;
    const writes=[];
    engine.isTextTrackVisible=()=>visible;
    engine.setTextTrackVisibility=value=>{visible=value;writes.push(value)};
    const select=engine.selectTextTrack.bind(engine);
    engine.selectTextTrack=track=>{select(track);engine.emit('textchanged')};
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const choices=await player.getTextTracks();
      let armed=true;
      player.subscribe(()=>{
        if(!armed)return;
        armed=false;
        nested=player.setTextTrack(action==='disable'?null:choices[1].id);
      });
      await player.setTextTrack(choices[0].id);
      await nested;
      assert.equal(visible,action==='replace');
      assert.deepEqual(writes,[action==='replace']);
      assert.equal(tracks.find(track=>track.active).id,action==='replace'?2:1);
      const active=(await player.getTextTracks()).filter(track=>track.active);
      assert.deepEqual(active.map(track=>track.id),action==='replace'?[choices[1].id]:[]);
    }finally{player.destroy()}
  });
}

test('Shaka does not show subtitles after a text change listener destroys the player',async()=>{
  const {video,engine,tracks}=fixture();
  const select=engine.selectTextTrack.bind(engine);
  let visible=false;
  engine.selectTextTrack=track=>{select(track);engine.emit('textchanged')};
  engine.setTextTrackVisibility=value=>{visible=value};
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const [track]=await player.getTextTracks();
  player.subscribe(()=>player.destroy());
  await player.setTextTrack(track.id);
  assert.equal(player.destroyed,true);
  assert.equal(tracks[0].active,true);
  assert.equal(visible,false);
});

for(const disabling of [false,true]){
  test('Shaka honors a new subtitle choice during visibility lookup when '+(disabling?'hiding':'showing'),async()=>{
    const {video,engine}=fixture();
    const writes=[];
    let armed=true,nested;
    Object.defineProperty(engine,'setTextTrackVisibility',{get(){
      if(armed){armed=false;engine.emit('texttrackvisibility')}
      return function(value){assert.equal(this,engine);writes.push(value)};
    }});
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const [track]=await player.getTextTracks();
      player.subscribe(()=>{nested=player.setTextTrack(disabling?track.id:null)});
      await player.setTextTrack(disabling?null:track.id);
      await nested;
      assert.deepEqual(writes,[disabling]);
    }finally{player.destroy()}
  });
}

test('Shaka direct provider does not change replacement-source text visibility',async()=>{
  const {video,engine}=fixture();
  const writes=[];
  engine.setTextTrackVisibility=value=>writes.push(value);
  let replacement;
  const provider=createShakaProvider(video,engine);
  const old=provider.getTextTracks()[0].id;
  engine.selectTextTrack=()=>{replacement=provider.loadSource({kind:'shaka',src:'/next.mpd'})};
  provider.setTextTrack(old);
  await replacement;
  assert.equal(engine.url,'/next.mpd');
  assert.deepEqual(writes,[]);
  assert.notEqual(provider.getTextTracks()[0].id,old);
});


for(const action of ['auto','manual','read-auto']){
  test('Shaka superseded manual quality cannot override the latest command: '+action,async()=>{
    const {video,engine,variants}=fixture();
    variants[2].audioId=4;
    const configure=engine.configure.bind(engine);
    const select=engine.selectVariantTrack.bind(engine);
    const read=engine.getVariantTracks.bind(engine);
    const selected=[];
    let nested,armed=true,emitOnRead=false;
    engine.selectVariantTrack=track=>{selected.push(track.id);select(track)};
    engine.configure=(path,value)=>{
      const result=configure(path,value);
      if(action==='read-auto')emitOnRead=true;
      else engine.emit('abrstatuschanged');
      return result;
    };
    engine.getVariantTracks=()=>{
      if(emitOnRead){emitOnRead=false;engine.emit('trackschanged')}
      return read();
    };
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const choices=await player.getQualities();
      player.subscribe(()=>{
        if(!armed)return;
        armed=false;
        nested=player.setQuality(action==='manual'?choices[3].id:'auto');
      });
      await player.setQuality(choices[2].id);
      await nested;
      assert.ok(nested);
      assert.deepEqual(selected,action==='manual'?[3]:[]);
      assert.equal(engine.getConfiguration().abr.enabled,action!=='manual');
      assert.equal(variants.find(track=>track.active).id,action==='manual'?3:1);
    }finally{player.destroy()}
  });
}

test('Shaka leaves the active variant alone when disabling ABR closes the player',async()=>{
  const {video,engine,variants}=fixture();
  const configure=engine.configure.bind(engine);
  engine.configure=(path,value)=>{
    const accepted=configure(path,value);
    engine.emit('abrstatuschanged');
    return accepted;
  };
  const player=createVideoPlayer(createShakaProvider(video,engine));
  const qualities=await player.getQualities();
  player.subscribe(()=>player.destroy());
  await player.setQuality(qualities[2].id);
  assert.equal(player.destroyed,true);
  assert.equal(variants.find(track=>track.active).height,360);
});

test('Shaka direct source replacement during ABR configuration supersedes manual quality',async()=>{
  const {video,engine}=fixture();
  const provider=createShakaProvider(video,engine);
  const old=provider.getQualities()[2].id;
  let replacement;
  const configure=engine.configure.bind(engine),selected=[];
  engine.configure=(path,value)=>{
    const result=configure(path,value);
    replacement=provider.loadSource({kind:'shaka',src:'/next.mpd'});
    return result;
  };
  engine.selectVariantTrack=track=>selected.push(track.id);
  provider.setQuality(old);
  await replacement;
  assert.equal(engine.url,'/next.mpd');
  assert.deepEqual(selected,[]);
  assert.notEqual(provider.getQualities()[2].id,old);
});

for(const mode of ['auto','manual']){
  test('Shaka initial quality lookup cannot overwrite a nested '+mode+' quality command',async()=>{
    const {video,engine,variants}=fixture();
    variants[2].audioId=4;
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const choices=await player.getQualities();
      await player.setQuality(choices[1].id);
      const read=engine.getVariantTracks.bind(engine);
      const select=engine.selectVariantTrack.bind(engine),selected=[];
      let nested,armed=true;
      engine.selectVariantTrack=track=>{selected.push(track.id);select(track)};
      engine.getVariantTracks=()=>{
        if(armed){armed=false;engine.emit('trackschanged')}
        return read();
      };
      player.subscribe(()=>{nested=player.setQuality(mode==='auto'?'auto':choices[3].id)});
      await player.setQuality(choices[2].id);
      await nested;
      assert.ok(nested);
      assert.equal(engine.getConfiguration().abr.enabled,mode==='auto');
      assert.deepEqual(selected,mode==='auto'?[]:[3]);
      assert.equal(variants.find(t=>t.active).id,mode==='auto'?1:3);
    }finally{player.destroy()}
  });
}

test('Shaka direct source replacement during initial quality lookup prevents old configuration',async()=>{
  const {video,engine}=fixture();
  const provider=createShakaProvider(video,engine);
  const old=provider.getQualities()[2].id;
  const read=engine.getVariantTracks.bind(engine);
  const configure=engine.configure.bind(engine),configurations=[],selected=[];
  let armed=true,replacement;
  engine.configure=(path,value)=>{configurations.push(value);return configure(path,value)};
  engine.selectVariantTrack=track=>selected.push(track.id);
  engine.getVariantTracks=()=>{
    if(armed){armed=false;replacement=provider.loadSource({kind:'shaka',src:'/next.mpd'})}
    return read();
  };
  provider.setQuality(old);
  await replacement;
  assert.equal(engine.url,'/next.mpd');
  assert.deepEqual(configurations,[]);
  assert.deepEqual(selected,[]);
  assert.notEqual(provider.getQualities()[2].id,old);
});

function trackAdmissionFixture(){
  const {video,engine,tracks}=fixture();
  const audio=[{id:10,language:'en',label:'English',active:true},{id:11,language:'fr',label:'French',active:false},{id:12,language:'de',label:'German',active:false}];
  const audioWrites=[],textWrites=[],visibilityWrites=[];
  let visible=false;
  engine.getAudioTracks=()=>audio.map(track=>({...track}));
  engine.selectAudioTrack=track=>{
    audioWrites.push(track.id);
    for(const entry of audio)entry.active=entry.id===track.id;
  };
  const select=engine.selectTextTrack.bind(engine);
  engine.selectTextTrack=track=>{textWrites.push(track?.id??null);select(track)};
  engine.isTextTrackVisible=()=>visible;
  engine.setTextTrackVisibility=value=>{visibilityWrites.push(value);visible=value};
  return {video,engine,tracks,audioWrites,textWrites,visibilityWrites};
}

for(const mode of ['replace','disable']){
  test('Shaka initial text lookup cannot override nested '+mode,async()=>{
    const f=trackAdmissionFixture();
    const player=createVideoPlayer(createShakaProvider(f.video,f.engine));
    try{
      const choices=await player.getTextTracks();
      let nested,armed=true;
      const read=f.engine.getTextTracks.bind(f.engine);
      f.engine.getTextTracks=()=>{
        if(armed){armed=false;f.engine.emit('textchanged')}
        return read();
      };
      player.subscribe(()=>{nested=player.setTextTrack(mode==='disable'?null:choices[1].id)});
      await player.setTextTrack(choices[0].id);
      await nested;
      assert.ok(nested);
      assert.deepEqual(f.textWrites,mode==='disable'?[]:[2]);
      assert.deepEqual(f.visibilityWrites,[mode!=='disable']);
      assert.deepEqual((await player.getTextTracks()).filter(track=>track.active).map(track=>track.id),mode==='disable'?[]:[choices[1].id]);
    }finally{player.destroy()}
  });
}

test('Shaka does not send an audio selection if a track update closes the player',async()=>{
  const f=trackAdmissionFixture();
  const player=createVideoPlayer(createShakaProvider(f.video,f.engine));
  const [,french]=await player.getAudioTracks();
  const read=f.engine.getAudioTracks;
  f.engine.getAudioTracks=()=>{
    f.engine.emit('audiotrackschanged');
    return read();
  };
  player.subscribe(()=>player.destroy());
  await player.setAudioTrack(french.id);
  assert.equal(player.destroyed,true);
  assert.deepEqual(f.audioWrites,[]);
});

test('Shaka initial audio lookup cannot override a nested audio selection',async()=>{
  const f=trackAdmissionFixture();
  const player=createVideoPlayer(createShakaProvider(f.video,f.engine));
  try{
    const choices=await player.getAudioTracks();
    let nested,armed=true;
    const read=f.engine.getAudioTracks.bind(f.engine);
    f.engine.getAudioTracks=()=>{
      if(armed){armed=false;f.engine.emit('audiotrackschanged')}
      return read();
    };
    player.subscribe(()=>{nested=player.setAudioTrack(choices[2].id)});
    await player.setAudioTrack(choices[1].id);
    await nested;
    assert.ok(nested);
    assert.deepEqual(f.audioWrites,[12]);
    assert.deepEqual((await player.getAudioTracks()).filter(track=>track.active).map(track=>track.id),[choices[2].id]);
  }finally{player.destroy()}
});

for(const kind of ['Audio','Text']){
  test('Shaka source replacement supersedes initial '+kind.toLowerCase()+' lookup',async()=>{
    const f=trackAdmissionFixture();
    const provider=createShakaProvider(f.video,f.engine);
    const get='get'+kind+'Tracks',set='set'+kind+'Track';
    const old=provider[get]()[0].id;
    const read=f.engine[get].bind(f.engine);
    let replacement,armed=true;
    f.engine[get]=()=>{
      if(armed){armed=false;replacement=provider.loadSource({kind:'shaka',src:'/replacement.mpd'})}
      return read();
    };
    provider[set](old);
    await replacement;
    assert.equal(f.engine.url,'/replacement.mpd');
    assert.deepEqual(f.audioWrites,[]);
    assert.deepEqual(f.textWrites,[]);
    assert.deepEqual(f.visibilityWrites,[]);
    assert.notEqual(provider[get]()[0].id,old);
    assert.throws(()=>provider[set](old),RangeError);
  });
}

test('Shaka audio and text selection admission remain independent',async()=>{
  const f=trackAdmissionFixture();
  const player=createVideoPlayer(createShakaProvider(f.video,f.engine));
  try{
    const audio=await player.getAudioTracks(),text=await player.getTextTracks();
    let nested,armed=true;
    const read=f.engine.getAudioTracks.bind(f.engine);
    f.engine.getAudioTracks=()=>{
      if(armed){armed=false;f.engine.emit('audiotrackschanged')}
      return read();
    };
    player.subscribe(()=>{nested=player.setTextTrack(text[1].id)});
    await player.setAudioTrack(audio[1].id);
    await nested;
    assert.ok(nested);
    assert.deepEqual(f.audioWrites,[11]);
    assert.deepEqual(f.textWrites,[2]);
    assert.deepEqual(f.visibilityWrites,[true]);
  }finally{player.destroy()}
});

test('Shaka an invalid nested audio selection does not supersede a valid pending selection',async()=>{
  const f=trackAdmissionFixture();
  const player=createVideoPlayer(createShakaProvider(f.video,f.engine));
  try{
    const audio=await player.getAudioTracks();
    let nested,armed=true;
    const read=f.engine.getAudioTracks.bind(f.engine);
    f.engine.getAudioTracks=()=>{
      if(armed){armed=false;f.engine.emit('audiotrackschanged')}
      return read();
    };
    player.subscribe(()=>{nested=assert.rejects(player.setAudioTrack('missing'),RangeError)});
    await player.setAudioTrack(audio[1].id);
    await nested;
    assert.ok(nested);
    assert.deepEqual(f.audioWrites,[11]);
  }finally{player.destroy()}
});


for(const action of ['destroy','source']){
  for(const [operation,method] of [
    ['audio','selectAudioTrack'], ['text','selectTextTrack'],
    ['disable fallback','selectTextTrack'], ['automatic quality','configure'],
    ['manual configuration','configure'], ['manual quality selection','selectVariantTrack']
  ]){
    test('Shaka '+operation+' is not dispatched after '+action+' during SDK method lookup',async()=>{
      const {video,engine}=fixture();
      engine.getAudioTracks=()=>[{id:1,language:'en',label:'English',active:true}];
      engine.selectAudioTrack=()=>{};
      const provider=createShakaProvider(video,engine),player=createVideoPlayer(provider);
      try{
        const id=operation==='audio'?(await player.getAudioTracks())[0].id:
          operation==='text'?(await player.getTextTracks())[0].id:
          operation==='disable fallback'?null:operation==='automatic quality'?'auto':
          (await player.getQualities())[2].id;
        const select=operation==='audio'?player.setAudioTrack:
          operation==='text'||operation==='disable fallback'?player.setTextTrack:player.setQuality;
        const dispatch=engine[method],calls=[];
        let armed=true,loading,obsoleteReads=0;
        if(operation==='manual quality selection'){
          const read=engine.getVariantTracks;
          engine.getVariantTracks=()=>{if(!armed)obsoleteReads++;return read()};
        }
        Object.defineProperty(engine,method,{configurable:true,get(){
          if(armed){
            armed=false;
            if(action==='destroy')player.destroy();
            else loading=provider.loadSource({kind:'shaka',src:'/replacement.mpd'});
          }
          return function(...args){assert.equal(this,engine);calls.push(args);return dispatch.apply(this,args)};
        }});
        await select.call(player,id);
        await loading;
        assert.deepEqual(calls,[]);
        if(operation==='manual quality selection'){
          assert.equal(engine.getConfiguration().abr.enabled,false);
          assert.equal(obsoleteReads,0);
        }
        if(action==='source')assert.equal(engine.url,'/replacement.mpd');
        else assert.equal(player.destroyed,true);
      }finally{player.destroy()}
    });
  }

  test('Shaka failed quality command does not restore ABR after '+action+' during rollback lookup',async()=>{
    const {video,engine}=fixture(),failure=Error('SDK rejected manual selection');
    const provider=createShakaProvider(video,engine),player=createVideoPlayer(provider);
    try{
      const id=(await player.getQualities())[2].id;
      engine.selectVariantTrack=()=>{throw failure};
      const configure=engine.configure,calls=[];
      let reads=0,loading;
      Object.defineProperty(engine,'configure',{configurable:true,get(){
        if(++reads===2){
          if(action==='destroy')player.destroy();
          else loading=provider.loadSource({kind:'shaka',src:'/replacement.mpd'});
        }
        return function(path,value){assert.equal(this,engine);calls.push(value);return configure.call(this,path,value)};
      }});
      await assert.rejects(player.setQuality(id),error=>error===failure);
      await loading;
      assert.deepEqual(calls,[false]);
    }finally{player.destroy()}
  });
}


for(const kind of ['audio','text','quality']){
  test('Shaka newer '+kind+' selection supersedes a command during SDK method lookup',async()=>{
    const {video,engine}=fixture();
    engine.getAudioTracks=()=>[
      {id:1,language:'en',label:'English',active:true},
      {id:2,language:'fr',label:'French',active:false}
    ];
    engine.selectAudioTrack=()=>{};
    const player=createVideoPlayer(createShakaProvider(video,engine));
    try{
      const choices=kind==='audio'?await player.getAudioTracks():
        kind==='text'?await player.getTextTracks():await player.getQualities();
      const select=kind==='audio'?player.setAudioTrack:kind==='text'?player.setTextTrack:player.setQuality;
      const method=kind==='audio'?'selectAudioTrack':kind==='text'?'selectTextTrack':'configure';
      const dispatch=engine[method],calls=[];
      const old=kind==='quality'?choices[2].id:choices[0].id;
      const latest=kind==='audio'?choices[1].id:kind==='text'?null:'auto';
      let armed=true,nested;
      Object.defineProperty(engine,method,{get(){
        if(armed){armed=false;nested=select.call(player,latest)}
        return function(...args){
          assert.equal(this,engine);
          calls.push(kind==='quality'?args[1]:args[0]?.id??null);
          return dispatch.apply(this,args);
        };
      }});
      await select.call(player,old);
      await nested;
      assert.deepEqual(calls,kind==='audio'?[2]:kind==='text'?[null]:[true]);
    }finally{player.destroy()}
  });
}


test('Shaka manual quality keeps the latest audio stream selected during SDK method lookup',async()=>{
  const {video,engine,variants}=fixture();
  const player=createVideoPlayer(createShakaProvider(video,engine));
  try{
    const id=(await player.getQualities())[2].id;
    const dispatch=engine.selectVariantTrack,calls=[];
    Object.defineProperty(engine,'selectVariantTrack',{get(){
      // The SDK switches the active audio stream while resolving the method.
      for(const variant of variants)variant.active=variant.id===3;
      return function(track){calls.push(track.id);return dispatch.call(this,track)};
    }});
    await assert.rejects(player.setQuality(id),RangeError);
    assert.deepEqual(calls,[]);
    assert.equal(variants.find(track=>track.active).audioId,7);
    assert.equal(engine.getConfiguration().abr.enabled,true);
  }finally{player.destroy()}
});

test('Shaka obsolete current-variant lookup cannot report a missing quality after source replacement',async()=>{
  const {video,engine}=fixture();
  const provider=createShakaProvider(video,engine),player=createVideoPlayer(provider);
  try{
    const id=(await player.getQualities())[2].id;
    const configure=engine.configure,read=engine.getVariantTracks;
    let revalidate=false,loading;
    engine.configure=function(path,value){
      const accepted=configure.call(this,path,value);
      if(!value)revalidate=true;
      return accepted;
    };
    engine.getVariantTracks=()=>{
      if(revalidate){
        revalidate=false;
        loading=provider.loadSource({kind:'shaka',src:'/replacement.mpd'});
        return [];
      }
      return read();
    };
    const calls=[];
    engine.selectVariantTrack=track=>calls.push(track);
    await player.setQuality(id);
    await loading;
    assert.deepEqual(calls,[]);
    assert.equal(engine.url,'/replacement.mpd');
  }finally{player.destroy()}
});
