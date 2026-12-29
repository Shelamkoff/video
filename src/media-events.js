/** Retire adapter commands and subscriptions without disposing the borrowed media. */
export function withMediaLifetime({subscribe,subscribeErrors,...controls},invalidate){
  let destroyed=false;
  const removers=new Set();
  const guard=operation=>(...args)=>{
    if(destroyed)throw new Error("Media provider has been destroyed");
    return operation(...args);
  };
  const observe=register=>guard(listener=>{
    const remove=register((...args)=>{if(!destroyed)listener(...args)});
    const unsubscribe=()=>{if(removers.delete(unsubscribe))remove()};
    removers.add(unsubscribe);
    // A listener can close the adapter before registration returns.
    if(destroyed)unsubscribe();
    return unsubscribe;
  });
  for(const [name,operation] of Object.entries(controls))controls[name]=guard(operation);
  return {
    ...controls,
    subscribe:observe(subscribe),
    subscribeErrors:observe(subscribeErrors),
    destroy(){
      if(destroyed)return;
      destroyed=true;
      invalidate();
      const failures=[];
      for(const remove of removers){
        try{remove()}catch(error){failures.push(error)}
      }
      if(failures.length)throw new AggregateError(failures,"Media subscription cleanup failed");
    }
  };
}

export function subscribeEvents(events,add,remove,listener,revoke=()=>{}){
  let active=true;
  const handler=()=>{if(active)listener()};
  const installed=[];
  const unsubscribe=()=>{
    active=false;
    const failures=[];
    for(const event of installed.splice(0)){
      try{remove(event,handler)}catch(error){failures.push(error)}
    }
    if(failures.length)throw new AggregateError(failures,"Could not remove media listeners");
  };
  try{for(const event of events){installed.push(event);add(event,handler)}}
  catch(error){
    revoke();
    try{unsubscribe()}catch(cleanup){throw new AggregateError([error,cleanup],"Media listener registration failed")}
    throw error;
  }
  return unsubscribe;
}

/** A single subscription spanning independent media and SDK event targets. */
export function subscribeTogether(listener,registers,registrationMessage,cleanupMessage){
  let active=true;
  const removers=[];
  const notify=()=>{if(active)listener()};
  function release(){
    active=false;
    const failures=[];
    for(const remove of removers.splice(0)){
      try{remove()}catch(error){failures.push(error)}
    }
    return failures;
  }
  try{
    for(const register of registers)removers.push(register(notify,()=>{active=false}));
  }catch(error){
    const failures=release();
    if(failures.length)throw new AggregateError([error,...failures],registrationMessage);
    throw error;
  }
  return ()=>{
    const failures=release();
    if(failures.length)throw new AggregateError(failures,cleanupMessage);
  };
}
