import { test } from 'node:test';
import { createVideoPlayer, UnsupportedOperationError } from '../src/index.js';
import { createNativeProvider } from '../src/native.js';
import { createVimeoProvider } from '../src/vimeo.js';
import { createYouTubeProvider } from '../src/youtube.js';

function equal(actual,expected){if(!Object.is(actual,expected))throw Error(`Expected ${String(expected)}, received ${String(actual)}`)}

async function rejects(action,kind){try{await action()}catch(error){if(error instanceof kind)return;throw error}throw Error("Expected rejection")}

function boundary(){
  const listeners=new Map();
  return {addEventListener(event,fn){if(!listeners.has(event))listeners.set(event,new Set());listeners.get(event).add(fn)},removeEventListener(event,fn){listeners.get(event)?.delete(fn)},emit(event){for(const fn of listeners.get(event)??[])fn()}};
}

function nativeFixture(){
  const tracks=[{kind:"captions",label:"English",language:"en",mode:"disabled"},{kind:"subtitles",label:"French",language:"fr",mode:"showing"},{kind:"metadata",label:"Markers",language:"",mode:"hidden"}];
  const list=Object.assign(tracks,boundary());
  return {...boundary(),textTracks:list,play:async()=>{},pause(){}};
}

function vimeoFixture(){
  let qualities=[{id:"auto",label:"Auto",active:true},{id:"720p",label:"720p",active:false}];
  let tracks=[{kind:"captions",label:"English",language:"en",mode:"disabled"},{kind:"subtitles",label:"French",language:"fr",mode:"showing"}];
  return {on(){},off(){},play:async()=>{},pause:async()=>{},getTextTracks:async()=>tracks,
    enableTextTrack:async(language,kind)=>{tracks=tracks.map(t=>({...t,mode:t.language===language&&t.kind===kind?"showing":"disabled"}))},
    disableTextTrack:async()=>{tracks=tracks.map(t=>({...t,mode:"disabled"}))},
    getQualities:async()=>qualities,setQuality:async id=>{if(!qualities.some(q=>q.id===id))throw new RangeError("Unknown quality");qualities=qualities.map(q=>({...q,active:q.id===id}))}};
}

test("native: selects a stable caption id and preserves metadata tracks", async()=>{const video=nativeFixture();const p=createVideoPlayer(createNativeProvider(video));const tracks=await p.getTextTracks();equal(tracks.length,2);equal(tracks[1].active,true);video.textTracks.reverse();await p.setTextTrack(tracks[0].id);equal((await p.getTextTracks()).find(t=>t.id===tracks[0].id).active,true);equal(video.textTracks.find(t=>t.kind==="metadata").mode,"hidden");equal(tracks[0].active,false);await rejects(()=>p.setTextTrack("missing"),RangeError);equal((await p.getTextTracks()).filter(t=>t.active).length,1);await p.setTextTrack(null);equal((await p.getTextTracks()).some(t=>t.active),false);p.destroy()});

test("native: text-track list changes invalidate state until destruction", async()=>{const video=nativeFixture();const p=createVideoPlayer(createNativeProvider(video));let count=0;p.subscribe(()=>count++);video.textTracks.emit("change");video.textTracks.emit("addtrack");equal(count,2);p.destroy();video.textTracks.emit("removetrack");equal(count,2)});

test("vimeo: quality and captions reflect SDK-confirmed selection", async()=>{const p=createVideoPlayer(createVimeoProvider(vimeoFixture()));const qualities=await p.getQualities();await p.setQuality("720p");equal((await p.getQualities()).find(q=>q.active).id,"720p");equal(qualities[0].active,true);const tracks=await p.getTextTracks();await p.setTextTrack(tracks[0].id);equal((await p.getTextTracks()).find(t=>t.active).language,"en");await p.setTextTrack(null);equal((await p.getTextTracks()).some(t=>t.active),false);await rejects(()=>p.setQuality("missing"),RangeError);p.destroy()});

test("youtube: supported rates are copied; manual quality and caption selection are not invented", async()=>{const rates=[.5,1,1.5,2];const sdk={getAvailablePlaybackRates:()=>rates,playVideo(){},pauseVideo(){}};const p=createVideoPlayer(createYouTubeProvider(sdk));const snapshot=await p.getPlaybackRates();rates.push(3);equal(snapshot.length,4);equal(Object.isFrozen(snapshot),true);equal(p.capabilities.qualitySelection,false);equal(p.capabilities.textTrackSelection,false);await rejects(()=>p.setQuality("720p"),UnsupportedOperationError);p.destroy()});

test("selection input must be explicit and nonempty", async()=>{const p=createVideoPlayer(createVimeoProvider(vimeoFixture()));await rejects(()=>p.setQuality(""),TypeError);await rejects(()=>p.setTextTrack(undefined),TypeError);await rejects(()=>p.setTextTrack(""),TypeError);p.destroy()});


for(const action of ["replace","disable"]){
  test("native text selection preserves the latest nested command: "+action,async()=>{
    const video=nativeFixture();
    video.textTracks.splice(2,0,{kind:"subtitles",label:"German",language:"de",mode:"disabled"});
    const p=createVideoPlayer(createNativeProvider(video));
    let nested,armed=true;
    try{
      const before=await p.getTextTracks();
      const first=video.textTracks[0];
      let mode=first.mode;
      Object.defineProperty(first,"mode",{
        get:()=>mode,
        set(value){mode=value;video.textTracks.emit("change")}
      });
      p.subscribe(()=>{
        if(!armed)return;
        armed=false;
        nested=p.setTextTrack(action==="disable"?null:before[2].id);
      });
      await p.setTextTrack(before[1].id);
      await nested;
      equal(!!nested,true);
      const active=(await p.getTextTracks()).filter(t=>t.active).map(t=>t.id);
      equal(JSON.stringify(active),JSON.stringify(action==="disable"?[]:[before[2].id]));
      equal(video.textTracks[3].mode,"hidden");
    }finally{p.destroy()}
  });
}
