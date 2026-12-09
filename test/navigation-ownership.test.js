import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoChapters,createChapterNavigation} from '../src/chapters.js';
import {createVideoSegments,createSegmentSkip} from '../src/segments.js';

const chapters=createVideoChapters([{start:0,title:'Intro'},{start:8,title:'Main'}]);
const segments=createVideoSegments([{id:'intro',kind:'intro',start:0,end:8}]);
const state={currentTime:3,duration:20,live:false,paused:true,ended:false};

function fixture(action){
  let release,projections=0,blocked=false;
  const held=new Promise(resolve=>{release=resolve}),seeks=[];
  const player={sourceRevision:0,capabilities:{seek:true,timeline:true},
    getState:()=>held,getTimeline:()=>({seekable:[[0,20]]}),seek:seconds=>{seeks.push(seconds)}};
  const original={player,sourceRevision:0,project(raw){projections++;return raw},resolveSeek:seconds=>seconds};
  let mapping=original;
  const options={coordinates:()=>mapping,blocked:()=>blocked};
  const nav=action==='chapter'?createChapterNavigation(player,chapters,options):createSegmentSkip(player,segments,options);
  return {nav,seeks,release:()=>release(state),projections:()=>projections,
    read:()=>action==='chapter'?nav.getCurrent():action==='candidate'?nav.getCandidate():nav.skip('intro'),
    invalidate(kind){
      if(kind==='source')player.sourceRevision++;
      if(kind==='mapping')mapping=null;
      if(kind==='blocked')blocked=true;
      if(kind==='disposed')nav.destroy();
    }};
}

for(const action of ['chapter','candidate','skip']){
  test(action+' does not project an obsolete asynchronous state observation',async()=>{
    for(const kind of ['source','mapping','blocked','disposed']){
      const f=fixture(action);
      try{
        const pending=f.read();
        f.invalidate(kind);f.release();
        assert.equal(await pending,action==='skip'?false:null,kind);
        assert.equal(f.projections(),0,kind);
        assert.deepEqual(f.seeks,[],kind);
      }finally{f.nav.destroy()}
    }
  });
  test(action+' projects a current observation and preserves normal navigation',async()=>{
    const f=fixture(action);
    try{
      const pending=f.read();f.release();
      const result=await pending;
      if(action==='chapter')assert.equal(result?.title,'Intro');
      else if(action==='candidate')assert.equal(result?.id,'intro');
      else assert.equal(result,true);
      assert.ok(f.projections()>0);
      assert.deepEqual(f.seeks,action==='skip'?[8]:[]);
    }finally{f.nav.destroy()}
  });
}
