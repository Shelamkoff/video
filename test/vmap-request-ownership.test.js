import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createVmapPlan,createVmapImaRequestFactory} from '../src/ads/vmap.js';

const ns='http://www.iab.net/videosuite/vmap';
const tag='https://ads.example/current-vast';
const xml='<VAST version="3.0"/>';
function element(localName,attributes={},children=[],textContent='',namespaceURI=ns){
  return {localName,namespaceURI,children,textContent,getAttribute:name=>Object.hasOwn(attributes,name)?attributes[name]:null};
}
function planFor(kind){
  const source=kind==='tag'?element('AdTagURI',{templateType:'vast3'},[],tag):
    element('VASTAdData',{},[element('VAST',{},[],xml,'')]);
  const root=element('VMAP',{version:'1.0'},[
    element('AdBreak',{timeOffset:'start',breakType:'linear'},[element('AdSource',{},[source])])
  ]);
  return createVmapPlan('<fixture/>',{
    parseXml:()=>({documentElement:root,doctype:null,getElementsByTagNameNS:()=>[]}),
    serializeXml:node=>node.textContent
  });
}
function fixture(kind,request){
  const plan=planFor(kind);
  const create=createVmapImaRequestFactory({getPlan:()=>plan,createRequest:()=>request});
  const context={break:plan.schedule[0],sourceRevision:1,contentRevision:1,signal:new AbortController().signal,markStarted:()=>true};
  return ()=>create(context);
}

for(const kind of ['tag','vast']){
  for(const [field,value] of [['adTagUrl','https://ads.example/host-vast'],['adsResponse','<VAST version="4.0"/>']]){
    test('VMAP '+kind+' rejects a request already containing '+field+' without modifying it',async()=>{
      const request={linearAdSlotWidth:640,[field]:value};
      const original={...request};
      await assert.rejects(fixture(kind,request)(),TypeError);
      assert.deepEqual(request,original);
    });
  }
  test('VMAP '+kind+' populates only its source field in a fresh request with empty SDK defaults',async()=>{
    for(const defaults of [{},{adTagUrl:'',adsResponse:''},{adTagUrl:undefined,adsResponse:undefined}]){
      const request={linearAdSlotWidth:640,...defaults};
      const expected={...request,...(kind==='tag'?{adTagUrl:tag}:{adsResponse:xml})};
      assert.equal(await fixture(kind,request)(),request);
      assert.deepEqual(request,expected);
    }
  });
}
