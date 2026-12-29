import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVideoPlayer} from '../src/index.js';
import {createVimeoProvider} from '../src/vimeo.js';

function deferred(){
  let resolve,reject;
  const promise=new Promise((a,b)=>{resolve=a;reject=b});
  return {promise,resolve,reject};
}
function fixture(){
  const calls=[],pending={Audio:[],Text:[]};
  const tracks={
    Audio:[{language:'en',kind:'main',label:'English',enabled:true},
      {language:'fr',kind:'main',label:'French',enabled:false}],
    Text:[{language:'en',kind:'captions',label:'English',mode:'showing'},
      {language:'fr',kind:'subtitles',label:'French',mode:'disabled'}]
  };
  let hold=false;
  const read=kind=>{
    if(!hold)return Promise.resolve(tracks[kind]);
    const d=deferred();pending[kind].push(d);return d.promise;
  };
  const sdk={
    on(){},off(){},play(){},pause(){},
    getAudioTracks:()=>read('Audio'),getTextTracks:()=>read('Text'),
    selectAudioTrack(language,kind){calls.push(['Audio',language,kind])},
    enableTextTrack(language,kind){calls.push(['Text',language,kind])},
    disableTextTrack(){calls.push(['Text',null])},
    loadVideo(id){calls.push(['load',id])}
  };
  const provider=createVimeoProvider(sdk),player=createVideoPlayer(provider);
  return {sdk,provider,player,calls,pending,tracks,hold(){hold=true},
    choose(kind,choice){return player['set'+kind+'Track'](choice)},
    async choices(kind){return player['get'+kind+'Tracks']()},
    expected(kind,index){const track=tracks[kind][index];return [kind,track.language,track.kind]},
    destroy(){player.destroy()}
  };
}

for(const kind of ['Audio','Text']){
  for(const order of ['older-first','newer-first']){
    test('Vimeo '+kind+' selection preserves invocation order: '+order,async()=>{
      const f=fixture();
      try{
        const choices=await f.choices(kind);f.hold();
        const older=f.choose(kind,choices[0].id),newer=f.choose(kind,choices[1].id);
        const [first,second]=f.pending[kind];
        if(order==='older-first'){
          first.resolve(f.tracks[kind]);await older;
          assert.deepEqual(f.calls,[f.expected(kind,0)]);
          second.resolve(f.tracks[kind]);await newer;
          assert.deepEqual(f.calls,[f.expected(kind,0),f.expected(kind,1)]);
        }else{
          second.resolve(f.tracks[kind]);await newer;
          first.resolve(f.tracks[kind]);await older;
          assert.deepEqual(f.calls,[f.expected(kind,1)]);
        }
      }finally{f.destroy()}
    });
  }

  test('Vimeo '+kind+' invalid newer choice does not revoke a valid pending choice',async()=>{
    const f=fixture();
    try{
      const choices=await f.choices(kind);f.hold();
      const older=f.choose(kind,choices[0].id),newer=f.choose(kind,'missing');
      const rejected=assert.rejects(newer,RangeError);
      f.pending[kind][1].resolve(f.tracks[kind]);await rejected;
      f.pending[kind][0].resolve(f.tracks[kind]);await older;
      assert.deepEqual(f.calls,[f.expected(kind,0)]);
    }finally{f.destroy()}
  });

  test('Vimeo '+kind+' suppresses a late lookup failure only after a newer valid command',async()=>{
    const f=fixture(),failure=Error('lookup failed');
    try{
      const choices=await f.choices(kind);f.hold();
      const older=f.choose(kind,choices[0].id),newer=f.choose(kind,choices[1].id);
      f.pending[kind][1].resolve(f.tracks[kind]);await newer;
      f.pending[kind][0].reject(failure);await older;
      assert.deepEqual(f.calls,[f.expected(kind,1)]);
      const current=f.choose(kind,choices[0].id);
      const rejected=assert.rejects(current,error=>error===failure);
      f.pending[kind][2].reject(failure);await rejected;
      assert.deepEqual(f.calls,[f.expected(kind,1)]);
    }finally{f.destroy()}
  });

  for(const outcome of ['resolve','reject']){
    test('Vimeo '+kind+' direct source load revokes pending lookup: '+outcome,async()=>{
      const f=fixture();
      try{
        const choices=await f.choices(kind);f.hold();
        const older=f.choose(kind,choices[0].id);
        await f.provider.loadSource({kind:'vimeo',src:'12345'});
        if(outcome==='resolve')f.pending[kind][0].resolve(f.tracks[kind]);
        else f.pending[kind][0].reject(Error('obsolete lookup'));
        await older;
        assert.deepEqual(f.calls,[['load',12345]]);
        const current=f.choose(kind,choices[1].id);
        f.pending[kind][1].resolve(f.tracks[kind]);await current;
        assert.deepEqual(f.calls,[['load',12345],f.expected(kind,1)]);
      }finally{f.destroy()}
    });
  }

  test('Vimeo '+kind+' pending choice survives an invalid source descriptor',async()=>{
    const f=fixture();
    try{
      const choices=await f.choices(kind);f.hold();
      const pending=f.choose(kind,choices[0].id);
      await assert.rejects(f.provider.loadSource({kind:'vimeo',src:'0'}),RangeError);
      f.pending[kind][0].resolve(f.tracks[kind]);await pending;
      assert.deepEqual(f.calls,[f.expected(kind,0)]);
    }finally{f.destroy()}
  });
}

test('Vimeo closing the player revokes pending track choices on the borrowed SDK',async()=>{
  const f=fixture();
  const [audio]=await f.choices('Audio');
  const [text]=await f.choices('Text');
  f.hold();
  const selecting=f.player.setAudioTrack(audio.id);
  const enabling=f.player.setTextTrack(text.id);
  f.player.destroy();

  f.pending.Audio[0].resolve(f.tracks.Audio);
  f.pending.Text[0].resolve(f.tracks.Text);
  await Promise.all([selecting,enabling]);
  assert.deepEqual(f.calls,[]);
});

test('Vimeo cannot restart playback or track discovery through a released provider',async()=>{
  const {provider,player,sdk,calls}=fixture();
  sdk.play=()=>calls.push('play');
  sdk.getAudioTracks=async()=>{calls.push('read');return []};
  player.destroy();
  await assert.rejects(provider.play(),/destroyed/);
  await assert.rejects(provider.loadSource({kind:'vimeo',src:'123'}),/destroyed/);
  await assert.rejects(provider.setTextTrack(null),/destroyed/);
  await assert.rejects(provider.getAudioTracks(),/destroyed/);
  await assert.rejects(provider.setAudioTrack('old'),/destroyed/);
  assert.deepEqual(calls,[]);
});

test('Vimeo preserves a dispatched rejection and drops a stale discovery failure after close',async()=>{
  const f=fixture(),ack=deferred(),failure=Error('SDK rejected subtitle change');
  const [audio]=await f.player.getAudioTracks();
  f.hold();
  const pending=f.player.setAudioTrack(audio.id);
  f.sdk.disableTextTrack=function(){
    assert.equal(this,f.sdk);
    return ack.promise;
  };
  const disabling=f.player.setTextTrack(null);
  f.player.destroy();

  f.pending.Audio[0].reject(Error('obsolete track list'));
  ack.reject(failure);
  await Promise.all([pending,assert.rejects(disabling,error=>error===failure)]);
});

test('Vimeo disabling subtitles revokes an unresolved enable lookup',async()=>{
  const f=fixture();
  try{
    const choices=await f.choices('Text');f.hold();
    const older=f.choose('Text',choices[0].id);
    await f.choose('Text',null);
    f.pending.Text[0].resolve(f.tracks.Text);await older;
    assert.deepEqual(f.calls,[['Text',null]]);
  }finally{f.destroy()}
});

test('Vimeo keeps subtitles off when disabled during SDK method lookup',async()=>{
  const f=fixture();
  try{
    const [text]=await f.player.getTextTracks();
    const enable=f.sdk.enableTextTrack;
    let disabling;
    Object.defineProperty(f.sdk,'enableTextTrack',{get(){
      disabling=f.player.setTextTrack(null);
      return enable;
    }});
    await f.player.setTextTrack(text.id);
    await disabling;
    assert.deepEqual(f.calls,[['Text',null]]);
  }finally{f.destroy()}
});

test('Vimeo audio and subtitle admission remain independent',async()=>{
  const f=fixture();
  try{
    const audio=await f.choices('Audio'),text=await f.choices('Text');f.hold();
    const a=f.choose('Audio',audio[1].id),t=f.choose('Text',text[1].id);
    f.pending.Text[0].resolve(f.tracks.Text);await t;
    f.pending.Audio[0].resolve(f.tracks.Audio);await a;
    assert.deepEqual(f.calls,[f.expected('Text',1),f.expected('Audio',1)]);
  }finally{f.destroy()}
});

test('Vimeo reports a dispatched SDK rejection even after a newer choice is accepted',async()=>{
  const f=fixture(),hold=deferred(),started=deferred(),failure=Error('SDK rejected selection');
  try{
    const choices=await f.choices('Audio');
    f.sdk.selectAudioTrack=(language,kind)=>{
      f.calls.push(['Audio',language,kind]);
      if(language==='en'){started.resolve();return hold.promise}
    };
    const older=f.choose('Audio',choices[0].id);
    const rejected=assert.rejects(older,error=>error===failure);
    await started.promise;
    await f.choose('Audio',choices[1].id);
    hold.reject(failure);await rejected;
    assert.deepEqual(f.calls,[f.expected('Audio',0),f.expected('Audio',1)]);
  }finally{f.destroy()}
});
