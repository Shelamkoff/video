import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVmapPlan,createVmapImaRequestFactory,VmapFormatError,VmapUnsupportedError} from '../src/ads/vmap.js';
import {createVideoPlayer} from '../src/index.js';
import {createAdController} from '../src/ads.js';

const ns='http://www.iab.net/videosuite/vmap';
function el(localName,attributes={},children=[],textContent='',namespaceURI=ns){
  return {localName,namespaceURI,children,textContent,getAttribute:name=>Object.hasOwn(attributes,name)?attributes[name]:null};
}
const tag=(uri='https://ads.example/vast',attrs={})=>el('AdSource',attrs,[el('AdTagURI',{templateType:'vast3'},[],uri)]);
const ad=(timeOffset,children=[tag()],attrs={})=>el('AdBreak',{timeOffset,breakType:'linear',...attrs},children);
function compile(children,options={}){
  const root=el('VMAP',{version:'1.0.1'},children);
  return createVmapPlan('<fixture/>',{parseXml:()=>({documentElement:root,doctype:null,getElementsByTagNameNS:()=>[]}),
    serializeXml:node=>node.textContent||'<'+node.localName+'/>',...options});
}
function context(entry,signal=new AbortController().signal){
  return {break:{id:entry.id,position:entry.position},sourceRevision:1,contentRevision:1,signal,markStarted:()=>true};
}
async function flush(){for(let i=0;i<80;i++)await Promise.resolve()}

test('linear VMAP offsets compile to deterministic pre/mid/post order without mutating input',()=>{
  const plan=compile([
    ad('end'),ad('25%'),ad('00:00:00.000'),ad('00:00:02.500'),ad('100%'),ad('#3'),ad('start')
  ],{duration:20,resolveOpportunity:index=>index===3?8:null});
  assert.deepEqual(plan.schedule.map(x=>x.position),['pre','pre',2.5,5,8,'post','post']);
  assert.equal(new Set(plan.schedule.map(x=>x.id)).size,7);
  for(const entry of plan.breaks){
    assert.equal(plan.getBreak(entry.id),entry);assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.source));assert.ok(Object.isFrozen(entry.tracking));
  }
  assert.equal(plan.getBreak('missing'),null);assert.ok(Object.isFrozen(plan.schedule));assert.ok(Object.isFrozen(plan));
  assert.deepEqual(compile([ad('0%'),ad('100%')]).schedule.map(x=>x.position),['pre','post']);
});

test('repeating offsets expand only within the content timeline, with unique occurrence identity',()=>{
  const plan=compile([ad('00:00:02',[],{repeatAfter:'00:00:03',breakId:'repeated'}),ad('00:00:05')],{duration:12});
  assert.deepEqual(plan.schedule.map(x=>x.position),[2,5,5,8,11]);
  assert.deepEqual(plan.breaks.filter(x=>x.breakId==='repeated').map(x=>x.occurrence),[0,1,2,3]);
  assert.equal(new Set(plan.breaks.map(x=>x.id)).size,plan.breaks.length);
  for(const entry of plan.breaks)assert.equal(plan.getBreak(entry.id),entry);
  assert.throws(()=>compile([ad('start',[],{repeatAfter:'00:00:00.001'})],{duration:60,maxBreaks:20}),RangeError);
  assert.throws(()=>compile([ad('end',[],{repeatAfter:'00:00:01'})],{duration:20}),VmapUnsupportedError);
  assert.throws(()=>compile([ad('start',[],{repeatAfter:'00:00:00'})],{duration:20}),VmapFormatError);
  assert.throws(()=>compile([ad('start',[],{repeatAfter:'00:00:01'})]),VmapUnsupportedError);
});

test('VMAP preserves source policies, tracking, extensions and opaque response payloads',()=>{
  const entry=ad('start',[
    tag('https://ads.example/vast?cb=[CACHEBUSTING]',{id:'src',allowMultipleAds:'0',followRedirects:'true'}),
    el('TrackingEvents',{},[el('Tracking',{event:'breakStart'},[],'https://ads.example/start'),el('Tracking',{event:'error'},[],'https://ads.example/error?[ERROR_CODE]')]),
    el('Extensions',{},[el('Extension',{},[],'<ext/>')])
  ],{breakId:'opening'});
  const plan=compile([entry,ad('end',[el('AdSource',{},[el('VASTAdData',{},[el('VAST',{},[],'<VAST version="3.0"/>','')])])]),
    ad('00:00:05',[el('AdSource',{},[el('CustomAdData',{templateType:'custom'},[],'payload')])]),
    el('Extensions',{},[el('Extension',{},[],'<root-ext/>')])]);
  assert.equal(plan.breaks[0].breakId,'opening');
  assert.deepEqual(plan.breaks[0].source,{id:'src',allowMultipleAds:false,followRedirects:true,kind:'tag',templateType:'vast3',uri:'https://ads.example/vast?cb=[CACHEBUSTING]'});
  assert.deepEqual(plan.breaks[0].tracking.map(x=>x.event),['breakStart','error']);
  assert.deepEqual(plan.breaks[0].extensions,['<ext/>']);assert.deepEqual(plan.extensions,['<root-ext/>']);
  assert.equal(plan.breaks[1].source.data,'payload');
  assert.equal(plan.breaks[2].source.xml,'<VAST version="3.0"/>');
  assert.equal(compile([ad('start',[el('AdSource',{},[el('VASTData',{},[el('VAST',{},[],'<VAST/>','')])])])]).breaks[0].source.kind,'vast');
});

test('invalid document, unsupported timing/type, ambiguous children and unsafe URI fail explicitly',()=>{
  for(const xml of ['', '<!DOCTYPE VMAP><VMAP/>','<!ENTITY x SYSTEM "x">'])assert.throws(()=>createVmapPlan(xml),VmapFormatError);
  for(const offset of ['','01:60:00','00:00:01.0000','101%','-1%','00:00:25'])assert.throws(()=>compile([ad(offset)],{duration:20}),VmapFormatError);
  assert.throws(()=>compile([ad('50%')]),VmapUnsupportedError);
  assert.throws(()=>compile([ad('#1')]),VmapUnsupportedError);
  assert.throws(()=>compile([ad('#1')],{resolveOpportunity:()=>-1}),VmapFormatError);
  assert.throws(()=>compile([ad('start',[],{breakType:'linear,display'})]),VmapUnsupportedError);
  assert.throws(()=>compile([ad('start',[tag(),tag()])]),VmapFormatError);
  assert.throws(()=>compile([ad('start',[tag('javascript:alert(1)')])]),VmapFormatError);
  assert.throws(()=>compile([ad('start',[tag('https://u:p@ads.example/vast')])]),VmapFormatError);
  assert.throws(()=>compile([ad('start',[tag(undefined,{allowMultipleAds:'maybe'})])]),VmapFormatError);
  assert.throws(()=>compile([ad('start',[el('AdSource')])]),VmapFormatError);
  assert.throws(()=>compile([ad('start',[el('TrackingEvents',{},[el('Tracking',{event:'bad'},[],'/x')])])]),VmapFormatError);
  assert.throws(()=>compile([el('AdBreak',{timeOffset:'start',breakType:'linear'},[tag()],'','urn:other')]),VmapFormatError);
  assert.throws(()=>compile([ad('start',[el('AdSource',{},[el('AdTagURI',{templateType:'vast3'},[],'https://ads.example/vast','urn:other')])])]),VmapFormatError);
  assert.throws(()=>compile([],{duration:Infinity}),RangeError);
  assert.throws(()=>compile([],{maxBreaks:0}),RangeError);
  assert.throws(()=>compile([],{parseXml:()=>({documentElement:el('VMAP',{version:'2.0'}),doctype:null,getElementsByTagNameNS:()=>[]})}),VmapUnsupportedError);
});

test('IMA request mapping supports single VAST tags and inline data, refusing unsupported policies',async()=>{
  const plan=compile([ad('start'),ad('end',[el('AdSource',{},[el('VASTAdData',{},[el('VAST',{},[],'<VAST/>','')])])]),ad('00:00:01',[])]);
  const request=createVmapImaRequestFactory({getPlan:()=>plan,createRequest:()=>({linearAdSlotWidth:640})});
  assert.deepEqual(await request(context(plan.breaks[0])),{linearAdSlotWidth:640,adTagUrl:'https://ads.example/vast'});
  assert.equal(await request(context(plan.breaks[1])),null);
  assert.deepEqual(await request(context(plan.breaks[2])),{linearAdSlotWidth:640,adsResponse:'<VAST/>'});
  await assert.rejects(request({...context(plan.breaks[0]),break:{id:'missing',position:'pre'}}),VmapFormatError);
  const controller=new AbortController();controller.abort();await assert.rejects(request(context(plan.breaks[0],controller.signal)),{name:'AbortError'});
  for(const plan of [
    compile([ad('start',[tag(undefined,{allowMultipleAds:'false'})])]),
    compile([ad('start',[tag(undefined,{followRedirects:'false'})])]),
    compile([ad('start',[tag(),el('TrackingEvents',{},[el('Tracking',{event:'breakEnd'},[],'/end')])])]),
    compile([ad('start',[el('AdSource',{},[el('CustomAdData',{templateType:'custom'},[],'payload')])])])
  ]){
    const unsupported=createVmapImaRequestFactory({getPlan:()=>plan,createRequest:()=>{throw Error('must not construct request')}});
    await assert.rejects(unsupported(context(plan.breaks[0])),VmapUnsupportedError);
  }
  const conflict=createVmapImaRequestFactory({getPlan:()=>plan,createRequest:()=>({adsResponse:'<VAST/>'})});
  await assert.rejects(conflict(context(plan.breaks[0])),TypeError);
});

test('compiled VMAP schedules execute pre, mid and post through the existing advertising controller',async()=>{
  let state={currentTime:0,duration:20,paused:true,ended:false};
  const listeners=new Set(),played=[],commands=[];
  const emit=()=>{for(const fn of [...listeners])fn()};
  const player=createVideoPlayer({
    getState:()=>state,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},
    play(){commands.push('play');state={...state,paused:false};emit()},
    pause(){commands.push('pause');state={...state,paused:true};emit()}
  });
  const plan=compile([ad('start'),ad('50%'),ad('end')],{duration:20});
  const request=createVmapImaRequestFactory({getPlan:()=>plan,createRequest:()=>({})});
  const ads=createAdController(player,{schedule:()=>plan.schedule,providers:[{id:'fixture',async playBreak(ctx){
    const value=await request(ctx);played.push([ctx.break.position,value.adTagUrl]);ctx.markStarted();return 'completed'
  }}]});
  player.use(ads.plugin);
  await ads.play();await flush();
  state={...state,currentTime:11};emit();await flush();
  state={...state,currentTime:20,paused:true,ended:true};emit();await flush();
  assert.deepEqual(played.map(x=>x[0]),['pre',10,'post']);
  assert.deepEqual(commands,['play','pause','play']);
  player.destroy();
});


test('fixed clock repeats preserve exact millisecond offsets and exclude the content end',()=>{
  const entry=ad('00:00:00.300',[],{repeatAfter:'00:00:00.300'});
  assert.deepEqual(compile([entry],{duration:.9}).schedule.map(value=>value.position),[.3,.6]);
  const longer=compile([entry],{duration:1});
  assert.deepEqual(longer.schedule.map(value=>value.position),[.3,.6,.9]);
  assert.deepEqual(longer.breaks.map(value=>value.occurrence),[0,1,2]);
  assert.deepEqual(compile([ad('start',[],{repeatAfter:'00:00:00.300'})],{duration:1}).schedule.map(value=>value.position),['pre',.3,.6,.9]);
  // Explicit percentage and opportunity offsets retain the caller's
  // seconds-based coordinate, without quantizing a fractional result.
  const resolved=.123456789;
  assert.deepEqual(compile([ad('#1',[],{repeatAfter:'00:00:00.100'})],{duration:.25,resolveOpportunity:()=>resolved}).schedule.map(value=>value.position),[resolved,resolved+.1]);
});

test('repeating schedules reject a later unrepresentable occurrence instead of duplicating its predecessor',()=>{
  // The parsed clock is inside the safe integer millisecond range, but
  // the public seconds representation cannot distinguish all increments.
  assert.throws(()=>compile([ad('2501999792:58:59.000',[],{repeatAfter:'00:00:00.001'})],{duration:9007199254740,maxBreaks:20}),VmapFormatError);
});


test('VMAP request mapping stops after cancellation in the plan or break resolver',async()=>{
  for(const withSource of [false,true]){
    const plan=compile([ad('start',withSource?[tag()]:[])]);
    const entry=plan.breaks[0];
    for(const phase of ['plan','break']){
      const controller=new AbortController(),reason=Error('cancelled '+phase);
      let breakReads=0,requests=0;
      const wrapped={...plan,getBreak(id){
        breakReads++;
        if(phase==='break')controller.abort(reason);
        return plan.getBreak(id);
      }};
      const create=createVmapImaRequestFactory({
        getPlan(){
          if(phase==='plan')controller.abort(reason);
          return wrapped;
        },
        createRequest(){requests++;return {}}
      });
      await assert.rejects(create(context(entry,controller.signal)),error=>error===reason);
      assert.equal(breakReads,phase==='plan'?0:1);
      assert.equal(requests,0);
    }
  }
});

test('VMAP does not populate a request that resolves after cancellation',async()=>{
  const plan=compile([ad('start')]),controller=new AbortController();
  const reason=Error('cancelled request preparation');
  let finish,created=false;
  const deferred=new Promise(resolve=>{finish=resolve});
  const create=createVmapImaRequestFactory({getPlan:()=>plan,createRequest(){created=true;return deferred}});
  const pending=create(context(plan.breaks[0],controller.signal));
  const rejected=assert.rejects(pending,error=>error===reason);
  assert.equal(created,true);
  controller.abort(reason);
  const request={linearAdSlotWidth:640};
  finish(request);
  await rejected;
  assert.deepEqual(request,{linearAdSlotWidth:640});
});

test('millisecond-aligned percentages and opportunities preserve document order at clock ties',()=>{
  const plan=compile([ad('7%'),ad('00:00:07.000'),ad('#1')],{duration:100,resolveOpportunity:()=>7});
  assert.deepEqual(plan.breaks.map(x=>[x.index,x.position]),[[0,7],[1,7],[2,7]]);
});

test('equivalent VMAP offsets do not charge a terminal repeat against the expansion limit',()=>{
  for(const offset of ['10%','#1','00:00:01.001']){
    const entry=ad(offset,[],{repeatAfter:'00:00:01.001'});
    const expected=Array.from({length:9},(_,i)=>(i+1)*1001/1000);
    assert.deepEqual(compile([entry],{duration:10.01,resolveOpportunity:()=>1.001,maxBreaks:9}).schedule.map(x=>x.position),expected);
  }
  const exact=1.001+Number.EPSILON;
  assert.equal(compile([ad('#1')],{resolveOpportunity:()=>exact}).breaks[0].position,exact);
});

test('fractional-duration percentage repeats exclude the exact terminal occurrence without erasing a representable earlier break',()=>{
  const terminal=30.0625;
  const before=30.062499999999996;
  const after=30.062500000000004;
  for(const [offset,repeat] of [['20%','00:00:04.810'],['60%','00:00:02.405']]){
    const entry=ad(offset,[],{repeatAfter:repeat});
    for(const duration of [before,terminal]){
      const plan=compile([entry],{duration,maxBreaks:5});
      assert.deepEqual(plan.breaks.map(value=>value.occurrence),[0,1,2,3,4],offset);
      assert.ok(plan.schedule.every(value=>typeof value.position==='number'&&value.position<duration),offset);
    }
    const longer=compile([entry],{duration:after,maxBreaks:6});
    assert.deepEqual(longer.breaks.map(value=>value.occurrence),[0,1,2,3,4,5],offset);
    assert.ok(longer.schedule.at(-1).position<after,offset);
    assert.throws(()=>compile([entry],{duration:after,maxBreaks:5}),RangeError);
  }
  const opportunity=compile([ad('#1',[],{repeatAfter:'00:00:00.001'})],{duration:terminal,maxBreaks:1,resolveOpportunity:()=>before});
  assert.equal(opportunity.schedule[0].position,before);
});
