/** Own one optional provider error subscription across live capability changes. */
export function createErrorChannel(player,listener){
  let active=true,observed,owned=null,probe=0,version=0;

  function release(){
    const previous=owned;
    owned=null;
    previous?.remove?.();
  }

  function sync(){
    if(!active)return;
    const sampled=++probe,supported=player.capabilities?.errors===true;
    if(!active||sampled!==probe||observed===supported)return;
    observed=supported;
    const change=++version;
    release();
    if(!active||change!==version||!supported)return;

    const owner={remove:null};
    owned=owner;
    try{
      const remove=player.subscribeErrors(error=>{
        if(!active||owned!==owner)return;
        const revision=player.sourceRevision;
        const supported=player.capabilities?.errors===true;
        if(active&&owned===owner&&supported&&revision===player.sourceRevision)listener(error);
      });
      // Callback registration can synchronously revoke support or release us.
      if(active&&owned===owner)owner.remove=remove;
      else remove();
    }catch(error){
      if(owned===owner)owned=null;
      throw error;
    }
  }

  function dispose(){
    if(!active)return;
    active=false;
    version++;
    release();
  }

  return Object.freeze({sync,dispose});
}
