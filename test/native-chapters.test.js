
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chaptersFromCues,observeNativeChapters} from '../src/chapters.js';

function boundary(){
  const listeners=new Map();
  return {addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn)},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn)},
    emit(name){for(const fn of [...(listeners.get(name)??[])])fn()},
    count(){return [...listeners.values()].reduce((sum,set)=>sum+set.size,0)}};
}
function track(language,kind='chapters'){
  return {...boundary(),kind,language,mode:'disabled',cues:null};
}
test('native cue conversion preserves exact intervals and treats cue markup as text',()=>{
  const index=chaptersFromCues([{startTime:0,endTime:2,text:'First'},{startTime:3,endTime:4,text:'<b>Second</b>',getCueAsHTML:()=>({textContent:'Second'})}]);
  assert.equal(index.at(0).title,'First');
  assert.equal(index.at(2),null);
  assert.equal(index.at(3).title,'Second');
  assert.equal(index.at(4),null);
  assert.throws(()=>chaptersFromCues([{startTime:0,endTime:3,text:'A'},{startTime:1,endTime:2,text:'B'}]),RangeError);
});
test('native chapter observer loads selected language, reacts to cue and track changes and restores owned mode',()=>{
  const en=track('en'),fr=track('fr'),captions=track('en','captions');
  const list=Object.assign([en,fr,captions],boundary());
  const video={...boundary(),textTracks:list};
  const snapshots=[];
  const off=observeNativeChapters(video,index=>snapshots.push(index),{language:'FR'});
  assert.equal(fr.mode,'hidden');assert.equal(en.mode,'disabled');assert.equal(captions.mode,'disabled');
  fr.cues=[{startTime:0,endTime:5,text:'Intro'}];video.emit('load');
  assert.equal(snapshots.at(-1).at(1).title,'Intro');
  fr.cues.push({startTime:5,endTime:8,text:'Finale'});fr.emit('cuechange');
  assert.equal(snapshots.at(-1).at(5).title,'Finale');
  list.splice(1,1);list.emit('removetrack');
  assert.equal(fr.mode,'disabled');assert.equal(snapshots.at(-1).items.length,0);
  off();off();assert.equal(list.count()+video.count()+fr.count(),0);
});
test('chapter observation clears on media load and reports malformed cues without touching captions',()=>{
  const chapters=track('en'),caption=track('en','captions');
  chapters.mode='showing';caption.mode='showing';
  chapters.cues=[{startTime:0,endTime:2,text:'Old'}];
  const video={...boundary(),textTracks:Object.assign([caption,chapters],boundary())};
  const snapshots=[],errors=[];
  const off=observeNativeChapters(video,index=>snapshots.push(index),{onError:e=>errors.push(e)});
  video.emit('emptied');assert.equal(snapshots.at(-1).items.length,0);
  chapters.cues=[{startTime:0,endTime:5,text:'A'},{startTime:1,endTime:2,text:'B'}];
  video.emit('load');assert.equal(errors.length,1);assert.equal(snapshots.at(-1).items.length,0);
  off();assert.equal(chapters.mode,'showing');assert.equal(caption.mode,'showing');
});
