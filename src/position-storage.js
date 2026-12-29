// Saves follow an asynchronous media read. A synchronous storage hook can
// clear the same key before setItem actually commits. Hide it immediately and
// perform that removal once the outer write returns, even if the write threw.
export function createPositionStorage(storage){
  const pending=new Map();
  function write(key,value,onRemoved){
    const operation={clear:value===null,onRemoved};
    pending.set(key,operation);
    try{
      const failures=[];
      if(value!==null){
        try{storage.setItem(key,value)}catch(error){failures.push(error)}
      }
      if(operation.clear){
        try{storage.removeItem(key);operation.onRemoved?.()}catch(error){failures.push(error)}
      }
      if(failures.length===1)throw failures[0];
      if(failures.length)throw new AggregateError(failures,'Position write and removal failed');
      return !operation.clear;
    }finally{pending.delete(key)}
  }
  return {
    getItem(key){return pending.get(key)?.clear?null:storage.getItem(key)},
    setItem(key,value){return write(key,value)},
    removeItem(key,onRemoved){
      const current=pending.get(key);
      if(!current){write(key,null,onRemoved);return}
      current.clear=true;
      current.onRemoved??=onRemoved;
    }
  };
}
