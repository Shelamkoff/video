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
