/**
 * Inspect non-weak edges in a V8 heap snapshot. The result is a diagnostic
 * graph path, not a proof of ownership: internal/ephemeron edges and
 * debugger roots can require interpretation in DevTools.
 */
export function inspectHeapRetainers(heap, targetIds, {includeNativeDocuments=false}={}){
  const {meta}=heap.snapshot;
  const {nodes,edges,strings}=heap;
  const nf=meta.node_fields,ef=meta.edge_fields;
  const ns=nf.length,es=ef.length;
  const ni=Object.fromEntries(nf.map((name,index)=>[name,index]));
  const ei=Object.fromEntries(ef.map((name,index)=>[name,index]));
  if(!ns||!es||nodes.length%ns||edges.length%es||
    ['type','name','id','self_size','edge_count'].some(name=>ni[name]===undefined)||
    ['type','name_or_index','to_node'].some(name=>ei[name]===undefined))
    throw new TypeError('Invalid heap snapshot layout');
  const nodeTypes=meta.node_types[ni.type],edgeTypes=meta.edge_types[ei.type];
  const count=nodes.length/ns;
  const starts=new Uint32Array(count+1),byId=new Map();
  const nativeDocuments=new Map();
  let edge=0;
  for(let i=0;i<count;i++){
    const offset=i*ns;
    starts[i]=edge;
    edge+=nodes[offset+ni.edge_count]*es;
    const id=String(nodes[offset+ni.id]);
    byId.set(id,i);
    // Native document class names are diagnostic candidates, not an exact
    // reconstruction of Chromium's process-wide DOM document counter.
    if(includeNativeDocuments&&nodeTypes[nodes[offset+ni.type]]==='native'){
      const name=strings[nodes[offset+ni.name]];
      if(/^(?:Detached )?[A-Za-z]*Document$/.test(name))nativeDocuments.set(id,{
        name,detachedness:ni.detachedness===undefined?null:nodes[offset+ni.detachedness]
      });
    }
  }
  starts[count]=edge;
  if(edge!==edges.length)throw new TypeError('Invalid heap snapshot edge counts');
  const node=i=>{
    const offset=i*ns;
    return {id:String(nodes[offset+ni.id]),type:nodeTypes[nodes[offset+ni.type]],
      name:String(strings[nodes[offset+ni.name]]).slice(0,200),selfSize:nodes[offset+ni.self_size]};
  };
  const edgeInfo=e=>{
    const type=edgeTypes[edges[e+ei.type]],raw=edges[e+ei.name_or_index];
    return {type,name:type==='element'||type==='hidden'?String(raw):String(strings[raw]).slice(0,240)};
  };
  const destination=e=>{
    const offset=edges[e+ei.to_node];
    if(offset%ns||offset<0||offset>=nodes.length)throw new TypeError('Invalid heap snapshot destination');
    return offset/ns;
  };
  // Walk from the snapshot root. Never treat a weak edge as a root path.
  const parent=new Int32Array(count).fill(-1),via=new Int32Array(count).fill(-1);
  const queue=new Uint32Array(count);
  let length=0;
  if(count){parent[0]=0;queue[length++]=0}
  for(let q=0;q<length;q++){
    const from=queue[q];
    for(let e=starts[from];e<starts[from+1];e+=es){
      if(edgeTypes[edges[e+ei.type]]==='weak')continue;
      const to=destination(e);
      if(parent[to]!==-1)continue;
      parent[to]=from;via[to]=e;queue[length++]=to;
    }
  }
  const requested=new Map();
  for(const id of new Set([...Array.from(targetIds,String),...nativeDocuments.keys()])){
    const target=byId.get(String(id));
    const path=[];
    if(target!==undefined&&parent[target]!==-1){
      for(let i=target;i!==0;i=parent[i])path.push({edge:edgeInfo(via[i]),node:node(i)});
      path.push({node:node(0)});path.reverse();
    }
    const report={id:String(id),found:target!==undefined,path,incomingCount:0,incoming:[]};
    if(nativeDocuments.has(id))report.nativeDocument=nativeDocuments.get(id);
    requested.set(String(id),report);
  }
  const targets=new Map([...requested.values()].filter(r=>r.found).map(r=>[byId.get(r.id),r]));
  for(let from=0;from<count;from++){
    for(let e=starts[from];e<starts[from+1];e+=es){
      const target=targets.get(destination(e));
      if(!target)continue;
      target.incomingCount++;
      if(target.incoming.length<64)target.incoming.push({from:node(from),edge:edgeInfo(e)});
    }
  }
  return [...requested.values()];
}
