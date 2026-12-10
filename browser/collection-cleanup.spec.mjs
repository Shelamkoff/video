import {test,expect} from './view-coverage-fixture.mjs';

// Native DOM with a controlled catalog subscription and cleanup failures at
// the borrowed event boundary. No mocks of selector implementation details.
async function exercise({mode,failSubscription,failGroup}){
  const {mountCollectionSelector}=await import('/src/collection-view.js');
  const container=document.createElement('div'),marker=document.createElement('span');
  container.append(marker);document.body.append(container);
  const a={id:'a',title:'Episode 1'},b={id:'b',title:'Episode 2'};
  const group={id:'season',title:'Season 1',items:[a,b]};
  const state={collection:{groups:[group]},currentGroup:group,currentItem:a,pendingIndex:null,revision:0};
  const mountFailure=Error('host append failed'),subscriptionFailure=Error('catalog unsubscribe failed'),groupFailure=Error('group listener removal failed');
  const attempts=[],commands=[];
  let root,groups,items,listener;
  const catalog={getState:()=>state,subscribe(fn){listener=fn;return()=>{
    attempts.push('catalog');listener=null;if(failSubscription)throw subscriptionFailure;
  }},selectGroup(id){commands.push(id);return state},selectItem(id){commands.push(id);return state}};
  const append=container.append.bind(container);
  container.append=node=>{
    append(node);root=node;[groups,items]=root.querySelectorAll('select');
    const groupRemove=groups.removeEventListener.bind(groups),itemRemove=items.removeEventListener.bind(items);
    groups.removeEventListener=(...args)=>{attempts.push('group');if(failGroup)throw groupFailure;return groupRemove(...args)};
    items.removeEventListener=(...args)=>{attempts.push('item');return itemRemove(...args)};
    if(mode==='mount')throw mountFailure;
  };
  let selector,error;
  try{
    selector=mountCollectionSelector(container,catalog);
    selector.destroy();
  }catch(failure){error=failure}
  // Revoked handlers cannot navigate even if their native removal failed.
  selector?.destroy();
  groups.value=group.id;groups.dispatchEvent(new Event('change'));
  items.value=b.id;items.dispatchEvent(new Event('change'));
  const describe=value=>value instanceof AggregateError?{message:value.message,errors:value.errors.map(describe)}:
    value===mountFailure?'mount':value===subscriptionFailure?'catalog':value===groupFailure?'group':String(value);
  const result={error:error?describe(error):null,attempts,commands,subscribed:listener!==null,
    rootRemoved:!root.isConnected,unrelatedPreserved:container.childNodes.length===1&&container.firstChild===marker};
  container.remove();
  return result;
}

const cleanup={message:'Collection selector cleanup failed',errors:['catalog','group']};
for(const scenario of [
  {name:'ordinary destroy is idempotent',mode:'destroy',failSubscription:false,failGroup:false,error:null},
  {name:'single cleanup failure retains its identity',mode:'destroy',failSubscription:true,failGroup:false,error:'catalog'},
  {name:'multiple cleanup failures do not leave owned DOM behind',mode:'destroy',failSubscription:true,failGroup:true,error:cleanup},
  {name:'mount failure retains its identity after successful rollback',mode:'mount',failSubscription:false,failGroup:false,error:'mount'},
  {name:'mount failure retains the original error and all rollback failures',mode:'mount',failSubscription:true,failGroup:true,
    error:{message:'Collection selector initialization failed',errors:['mount',cleanup]}}
]){
  test('collection selector: '+scenario.name,async({page})=>{
    await page.goto('/browser/streaming.html');
    const actual=await page.evaluate(exercise,scenario);
    expect(actual).toEqual({error:scenario.error,attempts:['catalog','group','item'],commands:[],subscribed:false,
      rootRemoved:true,unrelatedPreserved:true});
  });
}
