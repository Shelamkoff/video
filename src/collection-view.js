/** Native accessible group/item controls; borrow the catalog and own only the new DOM. */
export function mountCollectionSelector(container,collection,{
  groupLabel='Group',itemLabel='Video',groupPlaceholder='Choose a group',itemPlaceholder='Choose a video',
  onSelected=()=>{},onError=error=>console.error(error)
}={}){
  if(!container?.ownerDocument||typeof container.append!=='function')throw new TypeError('Expected a selector container');
  if([groupLabel,itemLabel,groupPlaceholder,itemPlaceholder].some(value=>typeof value!=='string'||!value.trim()))throw new TypeError('Selector labels must be nonempty');
  if(typeof onSelected!=='function'||typeof onError!=='function')throw new TypeError('Expected selector callbacks');
  const document=container.ownerDocument,root=document.createElement('div');
  root.className='vp-collection-selector';
  let active=true,busy=false,disabled=false,shownGroup=null;
  let state=collection.getState();
  function option(value,label,disabled=false){
    const node=document.createElement('option');node.value=value;node.textContent=label;node.disabled=disabled;return node;
  }
  function field(label){
    const wrapper=document.createElement('label'),caption=document.createElement('span'),select=document.createElement('select');
    caption.textContent=label;select.setAttribute('aria-label',label);
    // These controls reflect catalog state, not the embedding form. A
    // native form reset must never replace a committed or pending selection.
    select.setAttribute('form','');
    wrapper.append(caption,select);root.append(wrapper);return select;
  }
  const groups=field(groupLabel),items=field(itemLabel);
  groups.append(option('',groupPlaceholder,true));
  for(const group of state.collection.groups)groups.append(option(group.id,group.title||group.id,!group.items.length));
  function render(){
    if(!active)return;
    const group=state.pendingGroup??state.currentGroup,item=state.pendingItem??state.currentItem;
    const pending=busy||state.pendingIndex!==null;
    groups.value=group?.id??'';
    const groupId=group?.id??'';
    if(groupId!==shownGroup){
      shownGroup=groupId;
      items.replaceChildren(option('',itemPlaceholder,true));
      if(group)for(const item of group.items)items.append(option(item.id,item.title||item.id));
    }
    items.value=item?.id??'';
    groups.disabled=disabled||pending||!state.collection.groups.some(value=>value.items.length);
    items.disabled=disabled||pending||!group?.items.length;
    root.setAttribute('aria-busy',String(pending));
  }
  function report(error){if(active){try{Promise.resolve(onError(error)).catch(()=>{})}catch{/* Observer failure is isolated. */}}}
  async function select(action){
    if(!active||disabled||busy||state.pendingIndex!==null)return;
    busy=true;render();
    try{
      const result=await action();
      if(active){state=collection.getState();if(state.revision===result.revision&&state.currentItem?.id===result.currentItem?.id)await onSelected(result)}
    }catch(error){report(error)}
    finally{busy=false;if(active)render()}
  }
  const onGroup=()=>{const id=groups.value;if(id)void select(()=>collection.selectGroup(id))};
  const onItem=()=>{const id=items.value;if(id)void select(()=>collection.selectItem(id))};
  let unsubscribe=()=>{};
  function destroy(){
    if(!active)return;
    active=false;
    const failures=[];
    for(const cleanup of [unsubscribe,()=>groups.removeEventListener('change',onGroup),
      ()=>items.removeEventListener('change',onItem),()=>root.remove()]){
      try{cleanup()}catch(error){failures.push(error)}
    }
    if(failures.length===1)throw failures[0];
    if(failures.length)throw new AggregateError(failures,'Collection selector cleanup failed');
  }
  try{
    groups.addEventListener('change',onGroup);items.addEventListener('change',onItem);
    unsubscribe=collection.subscribe(value=>{state=value;render()});
    render();container.append(root);
  }catch(error){
    try{destroy()}catch(cleanup){throw new AggregateError([error,cleanup],'Collection selector initialization failed')}
    throw error;
  }
  return Object.freeze({destroy,setDisabled(value){
    if(typeof value!=='boolean')throw new TypeError('Disabled must be boolean');
    if(!active)return;disabled=value;render();
  }});
}
