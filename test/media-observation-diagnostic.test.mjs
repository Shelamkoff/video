import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeMetadataReads} from '../browser/diagnostic-media-observation.mjs';

function fixture(gate){
  const calls={state:0,timeline:0};
  const state={currentTime:3,duration:12,live:false,paused:true};
  const timeline={buffered:[[0,12]],seekable:[[0,12]]};
  const video={readyState:0,networkState:2,paused:true,ended:false,seeking:false,volume:.5,muted:true,playbackRate:1};
  const provider={getState(){calls.state++;return state},getTimeline(){calls.timeline++;return timeline},play(){return 'play'}};
  return {video,provider,state,timeline,calls,...observeMetadataReads(provider,video,gate)};
}

for(const gate of ['none','state','timeline','both']){
  test('diagnostic '+gate+' gates only the selected pre-metadata reads',()=>{
    const f=fixture(gate),stateGated=gate==='state'||gate==='both',timelineGated=gate==='timeline'||gate==='both';
    const earlyState=f.observed.getState(),earlyTimeline=f.observed.getTimeline();
    assert.deepEqual(f.calls,{state:stateGated?0:1,timeline:timelineGated?0:1});
    if(stateGated)assert.deepEqual(earlyState,{currentTime:null,duration:null,live:null,paused:true,ended:false,seeking:false,volume:.5,muted:true,playbackRate:1,buffering:false,loading:true});
    else assert.equal(earlyState,f.state);
    if(timelineGated)assert.deepEqual(earlyTimeline,{buffered:[],seekable:[]});
    else assert.equal(earlyTimeline,f.timeline);
    assert.deepEqual(f.reads,{state:{early:1,suppressed:stateGated?1:0,delegated:stateGated?0:1},timeline:{early:1,suppressed:timelineGated?1:0,delegated:timelineGated?0:1}});
    f.video.readyState=1;
    assert.equal(f.observed.getState(),f.state);
    assert.equal(f.observed.getTimeline(),f.timeline);
    assert.deepEqual(f.calls,{state:stateGated?1:2,timeline:timelineGated?1:2});
    assert.equal(f.observed.play(),'play');
    assert.equal(f.reads.state.early,1);
    assert.equal(f.reads.timeline.early,1);
    assert.equal(f.reads.state.delegated,stateGated?1:2);
    assert.equal(f.reads.timeline.delegated,timelineGated?1:2);
  });
}

test('diagnostic gate reactivates on a new resource without modifying the underlying provider',()=>{
  const f=fixture('both');
  f.video.readyState=4;
  assert.equal(f.observed.getState(),f.state);
  assert.equal(f.observed.getTimeline(),f.timeline);
  f.video.readyState=0;
  assert.equal(f.observed.getState().duration,null);
  assert.deepEqual(f.observed.getTimeline(),{buffered:[],seekable:[]});
  assert.deepEqual(f.calls,{state:1,timeline:1});
  // The original provider stays callable: no mutation or global monkey patch.
  assert.equal(f.provider.getState(),f.state);
  assert.equal(f.provider.getTimeline(),f.timeline);
});
