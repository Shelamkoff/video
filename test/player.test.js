import { test } from 'node:test';
import { createVideoPlayer, UnsupportedOperationError } from '../src/index.js';

function fixture() {
  let state={currentTime:0,duration:120,paused:true,ended:false,seeking:false,volume:1,muted:false,playbackRate:1};
  const listeners=new Set();
  const update=patch=>{Object.assign(state,patch);for(const listener of listeners)listener()};
  const provider={
    getState:()=>state,
    subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener)},
    play(){update({paused:false})},pause(){update({paused:true})},
    seek(seconds){update({currentTime:seconds})},
    setVolume(volume){update({volume})},setMuted(muted){update({muted})},
    setPlaybackRate(playbackRate){update({playbackRate})},
    destroy(){listeners.clear()}
  };
  return {provider,update};
}

function equal(actual,expected){if(!Object.is(actual,expected))throw Error(`Expected ${String(expected)}, received ${String(actual)}`)}

async function rejects(action,kind){try{await action()}catch(error){if(error instanceof kind)return;throw error}throw Error("Expected rejection")}

test("reads confirmed state after playback commands", () => (async(make)=>{const {provider}=fixture();const p=make(provider);await p.play();equal((await p.getState()).paused,false);await p.pause();equal((await p.getState()).paused,true);p.destroy()})(createVideoPlayer));

test("snapshots do not change with provider state", () => (async(make)=>{const {provider,update}=fixture();const p=make(provider);const before=await p.getState();update({currentTime:70});equal(before.currentTime,0);equal(Object.isFrozen(before),true);equal((await p.getState()).currentTime,70);p.destroy()})(createVideoPlayer));

test("volume, seeking, mute and speed preserve units", () => (async(make)=>{const {provider}=fixture();const p=make(provider);await p.seek(31.5);await p.setVolume(.25);await p.setMuted(true);await p.setPlaybackRate(1.5);const s=await p.getState();equal(s.currentTime,31.5);equal(s.volume,.25);equal(s.muted,true);equal(s.playbackRate,1.5);p.destroy()})(createVideoPlayer));

test("invalid numeric and boolean inputs do not change playback", () => (async(make)=>{const {provider}=fixture();const p=make(provider);for(const n of [NaN,Infinity,-1,1.01,"1"])await rejects(()=>p.setVolume(n),RangeError);for(const n of [NaN,Infinity,-1])await rejects(()=>p.seek(n),RangeError);await rejects(()=>p.setPlaybackRate(0),RangeError);await rejects(()=>p.setMuted(1),TypeError);const s=await p.getState();equal(s.volume,1);equal(s.currentTime,0);equal(s.playbackRate,1);equal(s.muted,false);p.destroy()})(createVideoPlayer));

test("unsupported commands reject explicitly", () => (async(make)=>{const {provider}=fixture();delete provider.seek;const p=make(provider);equal(p.capabilities.seek,false);await rejects(()=>p.seek(1),UnsupportedOperationError);p.destroy()})(createVideoPlayer));

test("independent subscriptions and idempotent disposal", () => (async(make)=>{const {provider,update}=fixture();const p=make(provider);let count=0;const listener=()=>count++;const a=p.subscribe(listener);p.subscribe(listener);update({currentTime:1});equal(count,2);a();a();update({currentTime:2});equal(count,3);p.destroy();p.destroy();update({currentTime:3});equal(count,3);await rejects(()=>p.play(),Error);await rejects(()=>p.getState(),Error)})(createVideoPlayer));

test("provider rejection is not reported as successful playback", () => (async(make)=>{const {provider}=fixture();const denied=new Error("Autoplay blocked");provider.play=()=>Promise.reject(denied);const p=make(provider);let actual;try{await p.play()}catch(e){actual=e}equal(actual,denied);equal((await p.getState()).paused,true);p.destroy()})(createVideoPlayer));

test("cleanup attempts all subscriptions and provider disposal", () => (async(make)=>{const {provider}=fixture();let cleaned=0;provider.subscribe=()=>()=>{cleaned++;throw Error("unsubscribe")};provider.destroy=()=>{cleaned++};const p=make(provider);p.subscribe(()=>{});p.subscribe(()=>{});await rejects(()=>p.destroy(),AggregateError);equal(cleaned,3);p.destroy();equal(cleaned,3)})(createVideoPlayer));

test('a subscriber thenable reports its original rejection without a second then lookup', async () => {
  const {provider, update} = fixture();
  const reported = [];
  const player = createVideoPlayer(provider, {onListenerError: error => reported.push(error)});
  const failure = new Error('subscriber failed');
  let first = true;
  player.subscribe(() => ({
    get then() {
      if (!first) throw new Error('already consumed');
      first = false;
      return (_, reject) => reject(failure);
    }
  }));
  try {
    update({currentTime: 5});
    await new Promise(resolve => setImmediate(resolve));
    equal(reported.length, 1);
    equal(reported[0], failure);
  } finally {
    player.destroy();
  }
});

test('a subscriber promise with an own then still reports the underlying rejection', async () => {
  const {provider, update} = fixture();
  const reported = [];
  const player = createVideoPlayer(provider, {onListenerError: error => reported.push(error)});
  const failure = new Error('subscriber failed');
  player.subscribe(() => {
    const result = Promise.reject(failure);
    result.then = null;
    return result;
  });
  try {
    update({currentTime: 5});
    await new Promise(resolve => setImmediate(resolve));
    equal(reported.length, 1);
    equal(reported[0], failure);
  } finally {
    player.destroy();
  }
});
