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
