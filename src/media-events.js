export function subscribeEvents(events,add,remove,listener){
  const handler=()=>listener();
  const installed=[];
  const unsubscribe=()=>{
    const failures=[];
    for(const event of installed.splice(0)){
      try{remove(event,handler)}catch(error){failures.push(error)}
    }
    if(failures.length)throw new AggregateError(failures,"Could not remove media listeners");
  };
  try{for(const event of events){add(event,handler);installed.push(event)}}
  catch(error){
    try{unsubscribe()}catch(cleanup){throw new AggregateError([error,cleanup],"Media listener registration failed")}
    throw error;
  }
  return unsubscribe;
}
