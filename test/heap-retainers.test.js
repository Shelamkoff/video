import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectHeapRetainers} from '../scripts/heap-retainers.mjs';

function fixture(){
  // Root -> holder -> player; the root's WeakRef shortcut must not count
  // as a retaining path. A separate object is reachable only weakly.
  return {
    snapshot:{meta:{
      node_fields:['id','edge_count','type','name','self_size'],
      node_types:['number','number',['synthetic','object'],'string','number'],
      edge_fields:['to_node','name_or_index','type'],
      edge_types:['node','string_or_number',['property','weak','internal','element','hidden']]
    }},
    strings:['root','holder','player','weak-only','holderRef','playerRef','weakRef','cycle'],
    nodes:[
      1,3,0,0,0,
      3,1,1,1,24,
      5,1,1,2,32,
      7,0,1,3,16
    ],
    edges:[
      10,6,1, 5,4,0, 15,6,1,
      10,5,0,
      5,7,2
    ]
  };
}

test('heap retention paths preserve real node IDs, exclude weak edges and handle cycles',()=>{
  const [player]=inspectHeapRetainers(fixture(),['5']);
  assert.equal(player.found,true);
  assert.deepEqual(player.path.map(step=>step.node.id),['1','3','5']);
  assert.deepEqual(player.path.slice(1).map(step=>step.edge.name),['holderRef','playerRef']);
  assert.equal(player.incomingCount,2);
  assert.deepEqual(player.incoming.map(value=>value.edge.type),['weak','property']);
  assert.equal(player.path.at(-1).node.selfSize,32);
});

test('heap retention analysis distinguishes weak-only targets and absent objects',()=>{
  const [weak,absent]=inspectHeapRetainers(fixture(),[7,99]);
  assert.equal(weak.found,true);
  assert.deepEqual(weak.path,[]);
  assert.equal(weak.incoming[0].edge.type,'weak');
  assert.equal(absent.found,false);
  assert.deepEqual(absent.path,[]);
  assert.equal(absent.incomingCount,0);
});

test('heap retention analysis rejects inconsistent snapshot layout',()=>{
  const heap=fixture();
  heap.nodes[1]=1;
  assert.throws(()=>inspectHeapRetainers(heap,[5]),/edge counts/);
});

function documentFixture(includeDetachedness=true){
  const names=['root','HTMLDocument','XMLDocument','DocumentTimeline','DocumentType','DocumentFragment','Detached HTMLDocument','Document','holder','document'];
  const fields=['id','edge_count','type','name','self_size',...(includeDetachedness?['detachedness']:[])];
  const row=(id,edges,type,name,detachedness)=>[id,edges,type,name,0,...(includeDetachedness?[detachedness]:[])];
  const width=fields.length;
  return {
    snapshot:{meta:{
      node_fields:fields,node_types:['number','number',['synthetic','object','native'],'string','number'],
      edge_fields:['to_node','name_or_index','type'],edge_types:['node','string_or_number',['property','weak','internal']]
    }},
    strings:names,
    nodes:[
      ...row(1,8,0,0,0),
      ...row(3,0,2,1,1),
      ...row(5,0,2,2,0),
      ...row(7,0,2,3,0),
      ...row(9,0,2,4,0),
      ...row(11,0,2,5,0),
      ...row(13,0,2,6,2),
      ...row(15,0,2,7,0),
      ...row(17,0,1,1,1)
    ],
    edges:Array.from({length:8},(_,index)=>[(index+1)*width,9,index===5?1:2]).flat()
  };
}

test('heap diagnostics discover native documents even without surviving tracked targets',()=>{
  const heap=documentFixture();
  assert.deepEqual(inspectHeapRetainers(heap,[]),[]);
  const reports=inspectHeapRetainers(heap,[],{includeNativeDocuments:true});
  assert.deepEqual(reports.map(({id,nativeDocument})=>({id,...nativeDocument})),[
    {id:'3',name:'HTMLDocument',detachedness:1},
    {id:'5',name:'XMLDocument',detachedness:0},
    {id:'13',name:'Detached HTMLDocument',detachedness:2},
    {id:'15',name:'Document',detachedness:0}
  ]);
  assert.deepEqual(reports[0].path.map(step=>step.node.id),['1','3']);
  assert.deepEqual(reports[2].path,[]);
  assert.equal(reports[2].incoming[0].edge.type,'weak');
});

test('native document diagnostics preserve explicit targets and tolerate missing detachedness metadata',()=>{
  const reports=inspectHeapRetainers(documentFixture(false),['17','3','99'],{includeNativeDocuments:true});
  assert.deepEqual(reports.map(r=>r.id),['17','3','99','5','13','15']);
  assert.equal(reports[0].nativeDocument,undefined);
  assert.deepEqual(reports[1].nativeDocument,{name:'HTMLDocument',detachedness:null});
  assert.equal(reports[2].found,false);
});
