export function subscribeEvents(events,add,remove,listener){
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
    try{unsubscribe()}catch(cleanup){throw new AggregateError([error,cleanup],"Media listener registration failed")}
    throw error;
  }
  return unsubscribe;
}
