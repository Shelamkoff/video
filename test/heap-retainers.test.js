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
