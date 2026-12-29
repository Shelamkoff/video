import { test } from 'node:test';
import { createVideoPlayer } from '../src/index.js';
import { createHlsProvider } from '../src/hls.js';

function equal(actual,expected){if(!Object.is(actual,expected))throw Error(`Expected ${String(expected)}, received ${String(actual)}`)}

async function rejects(action,kind){try{await action()}catch(error){if(error instanceof kind)return;throw error}throw Error("Expected rejection")}

function boundary(){
  const listeners=new Map();
  return {on(event,fn){if(!listeners.has(event))listeners.set(event,new Set());listeners.get(event).add(fn)},off(event,fn){listeners.get(event)?.delete(fn)},emit(event){for(const fn of listeners.get(event)??[])fn()}};
}

function fixture(){
  const engine=boundary();
  const native=boundary();
  const hls={...engine,levels:[{height:360,bitrate:650000},{height:720,bitrate:2200000}],manualLevel:-1,
    set nextLevel(index){this.manualLevel=index;this.emit("hlsLevelSwitching")},
    get nextLevel(){return this.manualLevel}};
  const video={addEventListener:native.on,removeEventListener:native.off,emit:native.emit,play:async()=>{},pause(){}};
  return {hls,video};
}

test("HLS: manual quality and ABR auto use the engine's next-level selection", async()=>{const {hls,video}=fixture();const p=createVideoPlayer(createHlsProvider(video,hls));const q=await p.getQualities();equal(q[0].active,true);equal(q[2].label,"720p · 2.2 Mbps");await p.setQuality(q[2].id);equal(hls.manualLevel,1);equal((await p.getQualities())[2].active,true);await p.setQuality("auto");equal(hls.manualLevel,-1);equal((await p.getQualities())[0].active,true);p.destroy()});

test("HLS: stale quality id cannot select a different stream after level removal", async()=>{const {hls,video}=fixture();const p=createVideoPlayer(createHlsProvider(video,hls));const q=await p.getQualities();hls.levels.shift();await rejects(()=>p.setQuality(q[1].id),RangeError);await p.setQuality(q[2].id);equal(hls.manualLevel,0);p.destroy()});

test("HLS: invalidates state on both media and engine events, then releases both subscriptions", async()=>{const {hls,video}=fixture();const p=createVideoPlayer(createHlsProvider(video,hls));let count=0;p.subscribe(()=>count++);video.emit("timeupdate");hls.emit("hlsManifestParsed");equal(count,2);p.destroy();video.emit("timeupdate");hls.emit("hlsLevelSwitched");equal(count,2);equal(hls.levels.length,2)});

test("HLS: empty manifest observations are safe and quality selection rejects missing ids",async()=>{
  const {hls,video}=fixture();hls.levels=null;
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const values=await p.getQualities();
  equal(values.length,1);equal(values[0].id,"auto");
  await rejects(()=>p.setQuality("missing"),RangeError);
  hls.levels=[{height:480,bitrate:1000000}];
  equal((await p.getQualities())[1].label,"480p · 1 Mbps");
  p.destroy();
});

test("HLS: manifest subtitles are selected through the streaming engine, not by guessing native track indices",async()=>{
  const {hls,video}=fixture();
  hls.subtitleTracks=[{name:"English",lang:"en"},{name:"French captions",lang:"fr",characteristics:"public.accessibility.transcribes-spoken-dialog,public.accessibility.describes-music-and-sound"}];
  hls.subtitleTrack=-1;
  hls.subtitleDisplay=false;
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const tracks=await p.getTextTracks();
  equal(tracks.length,2);equal(tracks[0].language,"en");equal(tracks[1].kind,"captions");
  await p.setTextTrack(tracks[1].id);
  equal(hls.subtitleTrack,1);equal(hls.subtitleDisplay,true);
  equal((await p.getTextTracks())[1].active,true);
  await p.setTextTrack(null);
  equal(hls.subtitleTrack,-1);equal(hls.subtitleDisplay,false);
  hls.subtitleTracks.shift();
  await rejects(()=>p.setTextTrack(tracks[0].id),RangeError);
  p.destroy();
});

test("HLS: subtitle updates invalidate observations and old source subtitle ids cannot be reused",async()=>{
  const {hls,video}=fixture();
  hls.subtitleTracks=[{name:"English",lang:"en"}];hls.subtitleTrack=-1;
  hls.loadSource=()=>{};
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const before=await p.getTextTracks();
  let count=0;p.subscribe(()=>count++);
  hls.emit("hlsSubtitleTracksUpdated");hls.emit("hlsSubtitleTrackSwitch");equal(count,2);
  const sourceNotices=[];
  const unsubscribe=p.subscribe(()=>sourceNotices.push([p.sourceRevision,p.sourceLoading]));
  await p.loadSource({kind:"hls",src:"https://cdn.example/next.m3u8"});
  equal(count,4);
  equal(JSON.stringify(sourceNotices),JSON.stringify([[1,true],[1,false]]));
  await rejects(()=>p.setTextTrack(before[0].id),RangeError);
  unsubscribe();
  p.destroy();hls.emit("hlsSubtitleTrackSwitch");equal(count,4);
});


test("HLS: fallback quality labels and absent bitrate do not invent metadata",async()=>{
  const {hls,video}=fixture();
  hls.levels=[{name:"Audio only"},{height:0,bitrate:0}];
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const q=await p.getQualities();
  equal(q[1].label,"Audio only");
  equal(q[2].label,"Level 2");
  p.destroy();
});

test("HLS: audio ids survive reorder but not a managed source change",async()=>{
  const {hls,video}=fixture();
  const first={name:"English",lang:"en"},second={lang:"fr"},third={};
  hls.audioTracks=[first,second,third];
  hls.audioTrack=0;
  hls.loadSource=()=>{};
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const tracks=await p.getAudioTracks();
  equal(tracks[0].active,true);
  equal(tracks[1].label,"fr");
  equal(tracks[2].label,"Audio");
  equal(tracks[2].language,"");
  hls.audioTracks=[third,first,second];
  await p.setAudioTrack(tracks[1].id);
  equal(hls.audioTrack,2);
  hls.audioTracks=[first,third];
  await rejects(()=>p.setAudioTrack(tracks[1].id),RangeError);
  await p.loadSource({kind:"hls",src:"/next.m3u8"});
  await rejects(()=>p.setAudioTrack(tracks[0].id),RangeError);
  equal((await p.getAudioTracks())[0].id===tracks[0].id,false);
  p.destroy();
});

test("HLS: without manifest subtitles, native in-band captions remain selectable",async()=>{
  const {hls,video}=fixture();
  const caption={kind:"captions",label:"English",language:"en",mode:"disabled"};
  video.textTracks=[caption,{kind:"metadata",mode:"hidden"}];
  hls.subtitleTracks=[];
  hls.subtitleTrack=-1;
  const p=createVideoPlayer(createHlsProvider(video,hls));
  const tracks=await p.getTextTracks();
  equal(tracks.length,1);
  await p.setTextTrack(tracks[0].id);
  equal(caption.mode,"showing");
  equal(hls.subtitleTrack,-1);
  await p.setTextTrack(null);
  equal(caption.mode,"disabled");
  equal(video.textTracks[1].mode,"hidden");
  p.destroy();
});

for(const action of ['disable','select']){
  test('HLS reconciles its owned in-band caption when a manifest subtitle command takes over: '+action,async()=>{
    const {hls,video}=fixture();
    const owned={kind:'captions',label:'English',language:'en',mode:'disabled'};
    const independent={kind:'captions',label:'Host',language:'en',mode:'disabled'};
    const metadata={kind:'metadata',mode:'hidden'};
    video.textTracks=[owned,independent,metadata];
    hls.subtitleTracks=[];hls.subtitleTrack=-1;hls.subtitleDisplay=false;
    const player=createVideoPlayer(createHlsProvider(video,hls));
    try{
      await player.setTextTrack((await player.getTextTracks())[0].id);
      equal(owned.mode,'showing');
      independent.mode='showing'; // a separate host-owned caption
      hls.subtitleTracks=[{name:'French',lang:'fr'}];
      const id=(await player.getTextTracks())[0].id;
      await player.setTextTrack(action==='disable'?null:id);
      equal(owned.mode,'disabled');equal(independent.mode,'showing');equal(metadata.mode,'hidden');
      equal(hls.subtitleTrack,action==='disable'?-1:0);
      equal(hls.subtitleDisplay,action==='select');
    }finally{player.destroy()}
  });
}

test('direct HLS source replacement revokes outstanding native fallback selection writes',()=>{
  const {hls,video}=fixture();
  const writes=[],loads=[];
  let provider,armed=true;
  const make=(name)=>{let mode='disabled';return {kind:'captions',label:name,language:'en',
    get mode(){return mode},
    set mode(value){
      mode=value;writes.push([name,value]);
      if(armed&&name==='first'){armed=false;provider.loadSource({kind:'hls',src:'/next.m3u8'})}
    }
  }};
  const first=make('first'),second=make('second'),replacement=make('replacement');
  video.textTracks=[first,second];hls.subtitleTracks=[];hls.subtitleTrack=-1;
  hls.loadSource=url=>{loads.push(url);video.textTracks=[replacement]};
  provider=createHlsProvider(video,hls);
  const old=provider.getTextTracks();
  provider.setTextTrack(old[1].id);
  equal(JSON.stringify(loads),JSON.stringify(['/next.m3u8']));
  equal(JSON.stringify(writes),JSON.stringify([['first','disabled']]));
  equal(second.mode,'disabled');equal(replacement.mode,'disabled');
  equal(provider.getTextTracks()[0].label,'replacement');
});

test('HLS stops loading when releasing a native caption closes the player',async()=>{
  const {hls,video}=admissionFixture();
  const events=boundary();
  let mode='disabled';
  const caption={
    kind:'captions',label:'English',language:'en',
    get mode(){return mode},
    set mode(value){mode=value;events.emit('change')}
  };
  video.textTracks=Object.assign([caption],{addEventListener:events.on,removeEventListener:events.off});
  hls.subtitleTracks=[];
  const player=createVideoPlayer(createHlsProvider(video,hls));
  const [track]=await player.getTextTracks();
  await player.setTextTrack(track.id);
  equal(caption.mode,'showing');
  player.subscribe(()=>{if(caption.mode==='disabled')player.destroy()});
  await player.loadSource({kind:'hls',src:'/next.m3u8'});
  equal(player.destroyed,true);
  equal(hls.loaded,undefined);
});

test('direct HLS load releases only its previously selected fallback caption before SDK source replacement',()=>{
  const {hls,video}=fixture();
  const owned={kind:'captions',label:'Owned',mode:'disabled'};
  const independent={kind:'subtitles',label:'Host',mode:'disabled'};
  video.textTracks=[owned,independent];hls.subtitleTracks=[];hls.subtitleTrack=-1;
  let observed;
  hls.loadSource=()=>{observed=[owned.mode,independent.mode]};
  const provider=createHlsProvider(video,hls);
  provider.setTextTrack(provider.getTextTracks()[0].id);
  independent.mode='showing';
  provider.loadSource({kind:'hls',src:'/next.m3u8'});
  equal(JSON.stringify(observed),JSON.stringify(['disabled','showing']));
});

for(const nested of ['manifest-disable','invalid-native']){
  test('HLS fallback selection respects nested command admission: '+nested,()=>{
    const {hls,video}=fixture();let provider,armed=true,firstMode='disabled';
    const writes=[];
    const first={kind:'captions',label:'First',get mode(){return firstMode},set mode(value){
      firstMode=value;writes.push(['first',value]);
      if(!armed)return;
      armed=false;
      if(nested==='manifest-disable'){
        hls.subtitleTracks=[{name:'Manifest'}];
        provider.setTextTrack(null);
      }else{
        let error;
        try{provider.setTextTrack('missing')}catch(caught){error=caught}
        equal(error instanceof RangeError,true);
      }
    }};
    const second={kind:'captions',label:'Second',mode:'disabled'};
    hls.subtitleTracks=[];hls.subtitleTrack=-1;hls.subtitleDisplay=false;
    video.textTracks=[first,second];provider=createHlsProvider(video,hls);
    provider.setTextTrack(provider.getTextTracks()[1].id);
    equal(second.mode,nested==='manifest-disable'?'disabled':'showing');
    equal(JSON.stringify(writes),JSON.stringify([['first','disabled']]));
  });
}

test("HLS: missing native captions are handled without fabricating a selection",async()=>{
  const {hls,video}=fixture();
  hls.subtitleTracks=[];
  hls.subtitleTrack=-1;
  const p=createVideoPlayer(createHlsProvider(video,hls));
  equal((await p.getTextTracks()).length,0);
  await p.setTextTrack(null);
  await rejects(()=>p.setTextTrack("missing"),RangeError);
  hls.subtitleTracks=[{}, {lang:"fr"}];
  const tracks=await p.getTextTracks();
  equal(tracks[0].label,"Subtitles");
  equal(tracks[0].language,"");
  equal(tracks[1].label,"fr");
  await p.setTextTrack(tracks[1].id);
  equal(hls.subtitleTrack,1);
  equal(hls.subtitleDisplay,undefined);
  equal((await p.getTextTracks())[1].active,true);
  p.destroy();
});

test("HLS: live fallback is restricted to native unbounded timelines",async()=>{
  const {hls,video}=fixture();
  video.duration=Infinity;
  video.seekable={length:1,start:()=>30,end:()=>60};
  const p=createVideoPlayer(createHlsProvider(video,hls));
  equal((await p.getState()).live,true);
  await p.goLive();
  equal(video.currentTime,60);
  video.duration=120;
  equal((await p.getState()).live,null);
  await rejects(()=>p.goLive(),RangeError);
  hls.latestLevelDetails={live:true};
  hls.liveSyncPosition=-1;
  await rejects(()=>p.goLive(),RangeError);
  equal(video.currentTime,60);
  p.destroy();
});


for(const action of ['enable-disable','disable-enable']){
  test('HLS preserves the latest subtitle visibility after nested selection: '+action,async()=>{
    const {hls,video}=fixture();
    hls.subtitleTracks=[{name:'English',lang:'en'}];
    let index=action==='disable-enable'?0:-1,display=index>=0;
    const writes=[];
    Object.defineProperties(hls,{
      subtitleTrack:{get:()=>index,set(value){index=value;hls.emit('hlsSubtitleTrackSwitch')}},
      subtitleDisplay:{get:()=>display,set(value){display=value;writes.push(value)}}
    });
    const player=createVideoPlayer(createHlsProvider(video,hls));
    let nested;
    try{
      const id=(await player.getTextTracks())[0].id;
      let armed=true;
      player.subscribe(()=>{
        if(!armed)return;
        armed=false;
        nested=player.setTextTrack(action==='enable-disable'?null:id);
      });
      await player.setTextTrack(action==='enable-disable'?id:null);
      await nested;
      const enabled=action==='disable-enable';
      equal(hls.subtitleTrack,enabled?0:-1);
      equal(hls.subtitleDisplay,enabled);
      equal(JSON.stringify(writes),JSON.stringify([enabled]));
      equal((await player.getTextTracks())[0].active,enabled);
    }finally{player.destroy()}
  });
}

test('HLS leaves subtitle visibility to the host when a switch listener destroys the player',async()=>{
  const {hls,video}=admissionFixture();
  let selected=-1;
  Object.defineProperty(hls,'subtitleTrack',{
    get:()=>selected,
    set(value){selected=value;hls.emit('hlsSubtitleTrackSwitch')}
  });
  const player=createVideoPlayer(createHlsProvider(video,hls));
  const [track]=await player.getTextTracks();
  player.subscribe(()=>player.destroy());
  await player.setTextTrack(track.id);
  equal(player.destroyed,true);
  equal(selected,0);
  equal(hls.subtitleDisplay,false);
});

test('HLS direct provider never changes replacement-source visibility from a stale subtitle command',()=>{
  const {hls,video}=fixture();
  hls.subtitleTracks=[{name:'English',lang:'en'}];
  let index=-1,display=false,provider,visibilityReads=0;
  const writes=[],loads=[];
  hls.loadSource=url=>loads.push(url);
  Object.defineProperties(hls,{
    subtitleTrack:{get:()=>index,set(value){index=value;provider.loadSource({kind:'hls',src:'/next.m3u8'})}},
    subtitleDisplay:{get(){visibilityReads++;return display},set(value){display=value;writes.push(value)}}
  });
  provider=createHlsProvider(video,hls);
  const old=provider.getTextTracks()[0].id;
  const readsBefore=visibilityReads;
  provider.setTextTrack(old);
  equal(visibilityReads,readsBefore);
  equal(JSON.stringify(loads),JSON.stringify(['/next.m3u8']));
  equal(JSON.stringify(writes),'[]');
  equal(display,false);
  equal(provider.getTextTracks()[0].id===old,false);
});

function admissionFixture(){
  const {hls,video}=fixture();
  hls.audioTracks=[{name:'English'},{name:'French'}];
  hls.audioTrack=0;
  hls.subtitleTracks=[{name:'English'},{name:'French'}];
  hls.subtitleTrack=-1;
  hls.subtitleDisplay=false;
  hls.loadSource=url=>{hls.loaded=url};
  return {hls,video};
}

const admissionKinds=[
  ['Audio','audioTracks','audioTrack','hlsAudioTracksUpdated'],
  ['Text','subtitleTracks','subtitleTrack','hlsSubtitleTracksUpdated'],
  ['Quality','levels','nextLevel','hlsLevelsUpdated']
];
for(const [kind,collection,selector,event] of admissionKinds){
  for(const action of ['replace','source','destroy','invalid']){
    test('HLS '+kind+' lookup preserves latest valid ownership: '+action,async()=>{
      const {hls,video}=admissionFixture();
      const provider=createHlsProvider(video,hls);
      const player=createVideoPlayer(provider);
      try{
        const get=kind==='Quality'?'getQualities':'get'+kind+'Tracks',set='set'+kind+(kind==='Quality'?'':'Track');
        const choices=await player[get](),start=kind==='Quality'?1:0;
        const values=hls[collection],writes=[];
        let selected=hls[selector],armed=true,nested,notified=false;
        Object.defineProperty(hls,selector,{
          get:()=>selected,
          set(value){selected=value;writes.push(value);if(kind==='Quality')hls.manualLevel=value}
        });
        Object.defineProperty(hls,collection,{get(){
          if(armed){armed=false;hls.emit(event)}
          return values;
        }});
        player.subscribe(()=>{
          if(notified)return;
          notified=true;
          if(action==='source')nested=provider.loadSource({kind:'hls',src:'/replacement.m3u8'});
          else if(action==='destroy')player.destroy();
          else if(action==='invalid')nested=rejects(()=>player[set]('missing'),RangeError);
          else nested=player[set](choices[start+1].id);
        });
        await player[set](choices[start].id);
        await nested;
        equal(notified,true);
        equal(JSON.stringify(writes),action==='replace'?'[1]':action==='invalid'?'[0]':'[]');
        if(action==='source'){
          equal(hls.loaded,'/replacement.m3u8');
          equal((await player[get]())[start].id===choices[start].id,false);
        }else if(action==='destroy'){
          equal(player.destroyed,true);
        }else{
          equal(selected,action==='replace'?1:0);
        }
      }finally{player.destroy()}
    });
  }
}

test('HLS automatic quality supersedes a manual command during level lookup',async()=>{
  const {hls,video}=admissionFixture();
  const player=createVideoPlayer(createHlsProvider(video,hls));
  try{
    const choices=await player.getQualities();
    const levels=hls.levels;
    let armed=true,nested,notified=false;
    Object.defineProperty(hls,'levels',{get(){
      if(armed){armed=false;hls.emit('hlsLevelsUpdated')}
      return levels;
    }});
    player.subscribe(()=>{if(!notified){notified=true;nested=player.setQuality('auto')}});
    await player.setQuality(choices[2].id);
    await nested;
    equal(notified,true);
    equal(hls.manualLevel,-1);
  }finally{player.destroy()}
});

test('HLS visibility getter can admit newer subtitle selection',async()=>{
  const {hls,video}=admissionFixture();
  const p=createVideoPlayer(createHlsProvider(video,hls));
  try{
    const id=(await p.getTextTracks())[0].id;
    let armed=true,nested,display=false;
    const writes=[];
    Object.defineProperty(hls,'subtitleDisplay',{
      get(){if(armed){armed=false;hls.emit('hlsSubtitleTrackSwitch')}return display},
      set(value){display=value;writes.push(value)}
    });
    p.subscribe(()=>{nested=p.setTextTrack(null)});
    await p.setTextTrack(id);await nested;
    equal(hls.subtitleTrack,-1);equal(display,false);
    equal(JSON.stringify(writes),'[false]');
  }finally{p.destroy()}
});

test('HLS subtitle lookup can be superseded during descriptor search',async()=>{
  const {hls,video}=admissionFixture();
  const p=createVideoPlayer(createHlsProvider(video,hls));
  try{
    const choices=await p.getTextTracks(),tracks=hls.subtitleTracks;
    let armed=true,nested;
    const first=tracks[0];
    Object.defineProperty(tracks,0,{get(){
      if(armed){armed=false;hls.emit('hlsSubtitleTracksUpdated')}
      return first;
    }});
    p.subscribe(()=>{nested=p.setTextTrack(choices[1].id)});
    await p.setTextTrack(choices[0].id);await nested;
    equal(hls.subtitleTrack,1);
    equal(hls.subtitleDisplay,true);
  }finally{p.destroy()}
});

test('HLS superseded empty manifest lookup does not mutate native captions',async()=>{
  const {hls,video}=admissionFixture();
  const caption={kind:'captions',label:'English',language:'en',mode:'showing'};
  const events=boundary();
  video.textTracks=Object.assign([caption],{addEventListener:events.on,removeEventListener:events.off});
  const p=createVideoPlayer(createHlsProvider(video,hls));
  try{
    const choices=await p.getTextTracks(),external=hls.subtitleTracks;
    let armed=true,nested;
    Object.defineProperty(hls,'subtitleTracks',{get(){
      if(armed){armed=false;hls.emit('hlsSubtitleTracksUpdated');return []}
      return external;
    }});
    p.subscribe(()=>{nested=p.setTextTrack(choices[1].id)});
    await p.setTextTrack(null);await nested;
    equal(hls.subtitleTrack,1);
    equal(hls.subtitleDisplay,true);
    equal(caption.mode,'showing');
  }finally{p.destroy()}
});

test('HLS audio and subtitle selection remain independent during nested observation',async()=>{
  const {hls,video}=admissionFixture();
  const p=createVideoPlayer(createHlsProvider(video,hls));
  try{
    const audio=await p.getAudioTracks(),text=await p.getTextTracks(),tracks=hls.audioTracks;
    let armed=true,nested;
    Object.defineProperty(hls,'audioTracks',{get(){
      if(armed){armed=false;hls.emit('hlsAudioTracksUpdated')}
      return tracks;
    }});
    p.subscribe(()=>{nested=p.setTextTrack(text[1].id)});
    await p.setAudioTrack(audio[1].id);await nested;
    equal(hls.audioTrack,1);equal(hls.subtitleTrack,1);equal(hls.subtitleDisplay,true);
  }finally{p.destroy()}
});
