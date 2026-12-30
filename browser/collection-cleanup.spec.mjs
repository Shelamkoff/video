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

test('collection selector stays controlled when the embedding form resets',async({page})=>{
  await page.goto('/browser/streaming.html');
  await page.evaluate(async()=>{
    const {createVideoPlayer}=await import('/src/index.js');
    const {createVideoSeries}=await import('/src/series.js');
    const {mountCollectionSelector}=await import('/src/collection-view.js');
    let release;
    const loads=[],selections=[];
    const player=createVideoPlayer({getState:()=>({}),subscribe:()=>()=>{},play(){},pause(){},
      loadSource(source){loads.push(source.src);return new Promise(resolve=>{release=resolve})}});
    const episode=(id,number)=>({id,number,title:id,source:{kind:'custom',src:id}});
    const series=createVideoSeries(player,{id:'show',seasons:[
      {id:'one',number:1,episodes:[episode('a1',1),episode('a2',2)]},
      {id:'two',number:2,episodes:[episode('b1',1),episode('b2',2)]}
    ]},{initialItemId:'b2'});
    const form=document.createElement('form'),host=document.createElement('input'),reset=document.createElement('button');
    form.id='host-form';host.name='host';host.defaultValue='host default';host.value='changed';
    reset.type='reset';reset.textContent='Reset host';form.append(host,reset);document.body.append(form);
    const selector=mountCollectionSelector(form,series,{groupLabel:'Season',itemLabel:'Episode',
      onSelected(value){selections.push(value.currentItem.id)}});
    window.collectionFormFixture={player,series,selector,form,host,loads,selections,complete(){release()}};
  });
  const form=page.locator('#host-form'),season=form.getByRole('combobox',{name:'Season'}),
    episode=form.getByRole('combobox',{name:'Episode'}),reset=form.getByRole('button',{name:'Reset host'}),
    host=form.locator('input[name=host]'),root=form.locator('.vp-collection-selector');
  const model=()=>page.evaluate(()=>{
    const {series,loads,selections}=window.collectionFormFixture,s=series.getState();
    return {selected:s.currentItem.id,pending:s.pendingItem?.id??null,loads:[...loads],selections:[...selections]};
  });
  await expect(season).toHaveValue('two');await expect(episode).toHaveValue('b2');
  await reset.click();await expect(host).toHaveValue('host default');
  await expect(season).toHaveValue('two');await expect(episode).toHaveValue('b2');
  expect(await model()).toEqual({selected:'b2',pending:null,loads:[],selections:[]});
  // Reset a host field while a user selection is pending; both disabled
  // selectors must continue displaying the pending group/item, not defaults.
  await season.selectOption('one');await expect(root).toHaveAttribute('aria-busy','true');
  await expect(season).toBeDisabled();await expect(episode).toBeDisabled();
  await expect(season).toHaveValue('one');await expect(episode).toHaveValue('a1');
  await host.fill('changed pending');await reset.click();await expect(host).toHaveValue('host default');
  await expect(season).toHaveValue('one');await expect(episode).toHaveValue('a1');
  expect(await model()).toEqual({selected:'b2',pending:'a1',loads:['a1'],selections:[]});
  await page.evaluate(()=>window.collectionFormFixture.complete());
  await expect(root).toHaveAttribute('aria-busy','false');
  await expect(season).toBeEnabled();await expect(episode).toBeEnabled();
  await episode.selectOption('a2');await expect(root).toHaveAttribute('aria-busy','true');
  await page.evaluate(()=>window.collectionFormFixture.complete());
  await expect(root).toHaveAttribute('aria-busy','false');
  await host.fill('changed accepted');await reset.click();await expect(host).toHaveValue('host default');
  await expect(season).toHaveValue('one');await expect(episode).toHaveValue('a2');
  expect(await model()).toEqual({selected:'a2',pending:null,loads:['a1','a2'],selections:['a1','a2']});
  await page.evaluate(()=>{
    const {selector,series,player,form}=window.collectionFormFixture;
    selector.destroy();series.destroy();player.destroy();form.remove();
  });
});
