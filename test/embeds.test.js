import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openVideoSource} from '../src/browser.js';
import {createYouTubeSourceFactory,createVimeoSourceFactory} from '../src/embeds.js';

function element(document) {
  return {ownerDocument:document,style:{},children:[],
    append(child){this.children.push(child);child.parent=this},
    remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this)}
  };
}
function container(){
  const document={defaultView:{location:{origin:'https://example.com'}},createElement(){return element(this)}};
  return element(document);
}
const id='dQw4w9WgXcQ';
test('YouTube factory uses official controls, waits for readiness, forwards errors and cleans only its own mount',async()=>{
  const root=container(), unrelated=element(root.ownerDocument);
  root.append(unrelated);
  let instance, config, destroyed=0, cued;
  class Player{
    constructor(target,options){instance=this;config=options;queueMicrotask(options.events.onReady)}
    cueVideoById(id){cued=id}
    destroy(){destroyed++}
  }
  const session=await openVideoSource('https://youtu.be/'+id,{factories:{youtube:createYouTubeSourceFactory(Player,{container:root})}});
  assert.equal(config.playerVars.controls,1);assert.equal(config.playerVars.autoplay,0);assert.equal(config.playerVars.origin,'https://example.com');
  assert.equal(config.videoId,id);assert.equal(cued,undefined);assert.equal(session.player.sourceRevision,0);assert.equal(root.children.length,2);
  await session.player.loadSource({kind:'youtube',src:'abcdefghijk'});
  assert.equal(cued,'abcdefghijk');assert.equal(session.player.sourceRevision,1);
  const errors=[];const off=session.player.subscribeErrors(error=>errors.push(error));
  config.events.onError({data:153});
  assert.deepEqual(errors,[{provider:'youtube',code:'153',message:'YouTube playback error (153)',fatal:true}]);
  off();config.events.onError({data:101});assert.equal(errors.length,1);
  await session.destroy();await session.destroy();
  assert.equal(destroyed,1);assert.deepEqual(root.children,[unrelated]);
  config.events.onError({data:100});assert.equal(errors.length,1);
});
test('a YouTube failure before readiness exposes the first SDK code without parsing a message',async()=>{
  const root=container();
  let destroyed=0;
  class Player{
    constructor(target,{events}){events.onError({data:150});events.onError({data:101});events.onReady()}
    destroy(){destroyed++}
  }
  const factory=createYouTubeSourceFactory(Player,{container:root});
  await assert.rejects(openVideoSource({kind:'youtube',src:id},{factories:{youtube:factory}}),{
    name:'Error',provider:'youtube',code:'150',message:'YouTube playback error (150)',fatal:true
  });
  assert.equal(destroyed,1);
  assert.equal(root.children.length,0);
});
test('YouTube factory cancels or times out before readiness and cleans its partial embed',async()=>{
  const root=container();
  let destroyed=0;
  class Player{destroy(){destroyed++}}
  const factory=createYouTubeSourceFactory(Player,{container:root,timeoutMs:10});
  await assert.rejects(openVideoSource({kind:'youtube',src:id},{factories:{youtube:factory}}),/timeout/);
  assert.equal(destroyed,1);assert.equal(root.children.length,0);
  const abort=new AbortController();
  const opening=openVideoSource({kind:'youtube',src:id},{signal:abort.signal,factories:{youtube:factory}});
  abort.abort();
  await assert.rejects(opening,{name:'AbortError'});
  assert.equal(destroyed,2);assert.equal(root.children.length,0);
});
test('YouTube initialization error is rejected and leaves no iframe mount',async()=>{
  const root=container();
  class Player{constructor(target,options){options.events.onError({data:101})}destroy(){}}
  await assert.rejects(openVideoSource({kind:'youtube',src:id},{factories:{youtube:createYouTubeSourceFactory(Player,{container:root})}}),/101/);
  assert.equal(root.children.length,0);
  assert.throws(()=>createYouTubeSourceFactory(Player,{container:root,width:199}),RangeError);
});
test('Vimeo factory preserves unlisted URL, waits for SDK and destroys its own instance',async()=>{
  const root=container(), calls=[];
  class Player{
    constructor(target,options){calls.push(options.url)}
    async ready(){calls.push('ready')}
    async loadVideo(source){calls.push(source)}
    async destroy(){calls.push('destroy')}
  }
  const url='https://player.vimeo.com/video/123?h=abc';
  const session=await openVideoSource(url,{factories:{vimeo:createVimeoSourceFactory(Player,{container:root})}});
  assert.deepEqual(calls,[url,'ready']);assert.equal(session.player.sourceRevision,0);
  await session.player.loadSource({kind:'vimeo',src:'456'});
  assert.deepEqual(calls,[url,'ready',456]);
  await session.destroy();assert.deepEqual(calls,[url,'ready',456,'destroy']);
  assert.equal(root.children.length,0);
});
test('Vimeo readiness rejection cleans owned embed',async()=>{
  const root=container();let destroyed=0;
  class Player{async ready(){throw Error('denied')}async destroy(){destroyed++}}
  await assert.rejects(openVideoSource({kind:'vimeo',src:'123'},{factories:{vimeo:createVimeoSourceFactory(Player,{container:root})}}),/denied/);
  assert.equal(destroyed,1);assert.equal(root.children.length,0);
});

test('YouTube error immediately after onReady is still an initialization failure',async()=>{
  const root=container();let destroyed=0,cued=0;
  class Player{
    constructor(target,{events}){events.onReady();events.onError({data:153})}
    cueVideoById(){cued++}
    destroy(){destroyed++}
  }
  await assert.rejects(openVideoSource({kind:'youtube',src:id},{factories:{youtube:createYouTubeSourceFactory(Player,{container:root})}}),/153/);
  assert.equal(cued,0);assert.equal(destroyed,1);assert.equal(root.children.length,0);
});
test('invalid YouTube poll interval is rejected before creating a mount or SDK',()=>{
  const root=container();let constructed=0;
  class Player{constructor(){constructed++}}
  assert.throws(()=>createYouTubeSourceFactory(Player,{container:root,pollInterval:99}),RangeError);
  assert.equal(constructed,0);assert.equal(root.children.length,0);
});

test('Vimeo constructor canonicalizes the www hostname without dropping the unlisted hash',async()=>{
  const root=container();let config;
  class Player{
    constructor(target,options){config=options}
    async ready(){}
    async destroy(){}
  }
  const session=await openVideoSource('https://www.vimeo.com/123/abc?h=private',{factories:{vimeo:createVimeoSourceFactory(Player,{container:root})}});
  assert.equal(config.url,'https://vimeo.com/123/abc?h=private');
  await session.destroy();
});


test('embed factories reject invalid configuration before allocating a wrapper',()=>{
  const root=container();
  class Player{constructor(){throw Error('must not construct')}}
  for(const create of [createYouTubeSourceFactory,createVimeoSourceFactory]){
    assert.throws(()=>create(Player,{}),TypeError);
    assert.throws(()=>create(Player,{container:{ownerDocument:{}}}),TypeError);
    for(const timeoutMs of [0,120001,Infinity,NaN])assert.throws(()=>create(Player,{container:root,timeoutMs}),RangeError);
  }
  for(const width of [NaN,Infinity,0,-1])assert.throws(()=>createVimeoSourceFactory(Player,{container:root,width}),RangeError);
  for(const height of [0,199,NaN,Infinity])assert.throws(()=>createYouTubeSourceFactory(Player,{container:root,height}),RangeError);
  for(const pollInterval of [NaN,Infinity,60001])assert.throws(()=>createYouTubeSourceFactory(Player,{container:root,pollInterval}),RangeError);
  assert.equal(root.children.length,0);
});

test('direct embed factories reject invalid sources and already aborted signals without allocation',async()=>{
  const root=container(),controller=new AbortController(),reason=new Error('cancelled before allocation');
  controller.abort(reason);
  class Player{constructor(){throw Error('must not construct')}}
  const yt=createYouTubeSourceFactory(Player,{container:root});
  const vimeo=createVimeoSourceFactory(Player,{container:root});
  await assert.rejects(yt({source:{kind:'youtube',src:id},signal:controller.signal}),error=>error===reason);
  await assert.rejects(vimeo({source:{kind:'vimeo',src:'123'},signal:controller.signal}),error=>error===reason);
  await assert.rejects(yt({source:{kind:'youtube',src:'invalid'}}),TypeError);
  for(const src of ['0','9007199254740992'])await assert.rejects(vimeo({source:{kind:'vimeo',src}}),RangeError);
  for(const src of ['http://vimeo.com/123','https://example.com/123','https://vimeo.com:444/123','https://name@vimeo.com/123','https://name:secret@vimeo.com/123'])await assert.rejects(vimeo({source:{kind:'vimeo',src}}),TypeError);
  assert.equal(root.children.length,0);
});

test('YouTube omits opaque document origins and delivers independent subscriptions with missing error code',async()=>{
  for(const defaultView of [undefined,{location:{origin:'null'}}]){
    const root=container();
    root.ownerDocument.defaultView=defaultView;
    let config;
    class Player{constructor(target,options){config=options;options.events.onReady()}destroy(){}}
    const session=await openVideoSource({kind:'youtube',src:id},{factories:{youtube:createYouTubeSourceFactory(Player,{container:root})}});
    assert.equal(Object.hasOwn(config.playerVars,'origin'),false);
    const received=[];
    const listener=error=>received.push(error);
    const a=session.player.subscribeErrors(listener);
    const b=session.player.subscribeErrors(listener);
    config.events.onError();
    assert.equal(received.length,2);
    assert.equal(received[0].code,'error');
    a();config.events.onError({data:150});
    assert.equal(received.length,3);
    b();await session.destroy();
    config.events.onReady();config.events.onError();
    assert.equal(received.length,3);
    assert.equal(root.children.length,0);
  }
});

test('Vimeo numeric ids reach the SDK and cancellation releases its pending readiness',async()=>{
  const root=container(),controller=new AbortController();
  const reason=new Error('cancelled while waiting');
  let config,resolveReady,destroyed=0;
  class Player{
    constructor(target,options){config=options}
    ready(){return new Promise(resolve=>{resolveReady=resolve})}
    async destroy(){destroyed++}
  }
  const factory=createVimeoSourceFactory(Player,{container:root});
  const opening=factory({source:{kind:'vimeo',src:'123'},signal:controller.signal});
  assert.equal(config.id,123);
  assert.equal(config.autoplay,false);
  assert.equal(config.controls,true);
  controller.abort(reason);
  await assert.rejects(opening,error=>error===reason);
  assert.equal(destroyed,1);
  assert.equal(root.children.length,0);
  resolveReady();
});

test('embed construction and disposal failures preserve original errors and remove the owned wrapper',async()=>{
  for(const [kind,create,src] of [['youtube',createYouTubeSourceFactory,id],['vimeo',createVimeoSourceFactory,'123']]){
    const root=container(),failure=new Error('constructor failed'),cleanup=new Error('destroy failed');
    class Broken{constructor(){throw failure}}
    await assert.rejects(create(Broken,{container:root})({source:{kind,src}}),error=>error===failure);
    assert.equal(root.children.length,0);
    class Player{
      constructor(target,options){if(kind==='youtube')options.events.onError({data:150})}
      ready(){return Promise.reject(failure)}
      destroy(){throw cleanup}
    }
    await assert.rejects(create(Player,{container:root})({source:{kind,src}}),error=>{
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length,2);
      assert.ok(error.errors[1] instanceof AggregateError);
      assert.equal(error.errors[1].errors[0],cleanup);
      return true;
    });
    assert.equal(root.children.length,0);
  }
});

test('iframe factories roll back a partially attached wrapper without disturbing other nodes',async()=>{
  for(const [kind,create,src] of [['youtube',createYouTubeSourceFactory,id],['vimeo',createVimeoSourceFactory,'123']]){
    for(const failRemove of [false,true]){
      const root=container(),unrelated=element(root.ownerDocument);
      root.append(unrelated);
      const append=root.append.bind(root),failure=Error('mount failed'),cleanup=Error('remove failed');
      let wrapper,constructed=0;
      root.append=child=>{
        wrapper=child;append(child);
        if(failRemove)child.remove=()=>{throw cleanup};
        throw failure;
      };
      class Player{constructor(){constructed++}}
      await assert.rejects(create(Player,{container:root})({source:{kind,src}}),error=>
        failRemove?error instanceof AggregateError&&error.errors[0]===failure&&error.errors[1]===cleanup:error===failure);
      assert.equal(constructed,0);
      assert.deepEqual(root.children,failRemove?[unrelated,wrapper]:[unrelated]);
    }
  }
});

test('iframe factory cancellation during mounting prevents SDK allocation',async()=>{
  for(const [kind,create,src] of [['youtube',createYouTubeSourceFactory,id],['vimeo',createVimeoSourceFactory,'123']]){
    const root=container(),controller=new AbortController(),reason=Error('mount cancelled');
    const unrelated=element(root.ownerDocument);root.append(unrelated);
    const append=root.append.bind(root);let constructed=0;
    root.append=child=>{append(child);controller.abort(reason)};
    class Player{constructor(){constructed++;throw Error('must not construct')}}
    await assert.rejects(create(Player,{container:root})({source:{kind,src},signal:controller.signal}),error=>error===reason);
    assert.equal(constructed,0);assert.deepEqual(root.children,[unrelated]);
  }
});

test('iframe factory resources share one terminal disposal including reentrant SDK destruction and failure',async()=>{
  for(const [kind,create,src] of [['youtube',createYouTubeSourceFactory,id],['vimeo',createVimeoSourceFactory,'123']]){
    for(const fail of [false,true]){
      const root=container(),unrelated=element(root.ownerDocument),failure=Error('SDK cleanup failed');
      root.append(unrelated);
      let finish,owned,nested,destructions=0;
      const gate=new Promise(resolve=>{finish=resolve});
      class Player{
        constructor(target,options){options.events?.onReady()}
        async ready(){}
        async destroy(){
          destructions++;
          if(destructions===1)nested=owned.dispose();
          await gate;
          if(fail)throw failure;
        }
      }
      owned=await create(Player,{container:root})({source:{kind,src}});
      const closing=owned.dispose(),outcome=closing.then(()=>({ok:true}),error=>({error}));
      try{
        assert.equal(nested,closing);
        assert.equal(owned.dispose(),closing);
        assert.equal(destructions,1);
        assert.equal(root.children.length,2);
      }finally{finish();await outcome}
      const result=await outcome;
      assert.deepEqual(root.children,[unrelated]);
      assert.equal(owned.dispose(),closing);
      assert.equal(destructions,1);
      if(fail){
        assert.ok(result.error instanceof AggregateError);
        assert.deepEqual(result.error.errors,[failure]);
        await assert.rejects(owned.dispose(),error=>error===result.error);
      }else assert.equal(result.ok,true);
    }
  }
});
