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
