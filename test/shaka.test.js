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
