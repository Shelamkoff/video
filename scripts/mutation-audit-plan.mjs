// Deterministic, disjoint source-wide mutation partitions and report validation.
const statuses=['Killed','Survived','NoCoverage','CompileError','RuntimeError','Timeout','Ignored','Pending'];
const byPath=(a,b)=>a<b?-1:a>b?1:0;

export function createMutationPlan(files,limit=12){
  if(!Number.isSafeInteger(limit)||limit<1)throw new RangeError('Expected positive shard count');
  if(!Array.isArray(files)||!files.length)throw new Error('No tracked source files');
  const seen=new Set();
  for(const {path,size} of files){
    if(typeof path!=='string'||!/^src\/.+\.js$/.test(path)||path.includes(',')||
      !Number.isSafeInteger(size)||size<0)throw new TypeError('Invalid mutation source entry');
    if(seen.has(path))throw new Error('Duplicate mutation source: '+path);
    seen.add(path);
  }
  const groups=Array.from({length:Math.min(limit,files.length)},(_,index)=>({
    id:String(index+1).padStart(2,'0'),bytes:0,files:[]
  }));
  for(const file of [...files].sort((a,b)=>b.size-a.size||byPath(a.path,b.path))){
    const group=groups.reduce((best,next)=>next.bytes<best.bytes||
      (next.bytes===best.bytes&&next.files.length<best.files.length)?next:best);
    group.files.push(file.path);group.bytes+=file.size;
  }
  return groups.map(group=>({id:group.id,mutate:group.files.sort(byPath).join(','),bytes:group.bytes}));
}

const emptyCounts=()=>Object.fromEntries(statuses.map(status=>[status,0]));
function outcomes(counts){
  const detected=counts.Killed+counts.Timeout;
  return {detected,valid:detected+counts.Survived+counts.NoCoverage,
    survived:counts.Survived,uncovered:counts.NoCoverage,timeouts:counts.Timeout};
}

export function summarizeMutationReports(plan,reports){
  const counts=emptyCounts(),files={};
  const errors=[],expected=new Set(),reported=new Set(),ids=new Set();
  let completeShards=0;
  for(const shard of plan){
    const paths=new Set(shard.mutate.split(','));
    if(ids.has(shard.id))errors.push('Duplicate shard '+shard.id);
    ids.add(shard.id);
    for(const path of paths){
      if(expected.has(path))errors.push('Duplicate planned source '+path);
      expected.add(path);
    }
    const report=reports[shard.id];
    const start=errors.length;
    if(!report?.files||typeof report.files!=='object'||Array.isArray(report.files)){
      errors.push('Missing or invalid report for shard '+shard.id);
      continue;
    }
    for(const [path,file] of Object.entries(report.files)){
      if(!paths.has(path)){errors.push('Unexpected file in shard '+shard.id+': '+path);continue}
      if(reported.has(path)){errors.push('Duplicate reported source '+path);continue}
      if(!Array.isArray(file?.mutants)){errors.push('Invalid mutants in '+path);continue}
      reported.add(path);
      const local=emptyCounts();
      for(const mutant of file.mutants){
        if(!Object.hasOwn(counts,mutant?.status)){
          errors.push('Unknown mutant status in '+path);continue;
        }
        counts[mutant.status]++;
        local[mutant.status]++;
        if(mutant.status==='Pending')errors.push('Pending mutant in '+path);
      }
      files[path]=outcomes(local);
    }
    for(const path of paths)if(!reported.has(path))errors.push('Missing source in shard '+shard.id+': '+path);
    if(errors.length===start)completeShards++;
  }
  for(const id of Object.keys(reports))if(!ids.has(id))errors.push('Unexpected shard report '+id);
  const {detected,valid}=outcomes(counts);
  const invalid=counts.CompileError+counts.RuntimeError;
  if(!valid)errors.push('No valid mutation outcomes');
  const complete=errors.length===0&&completeShards===plan.length;
  const score=complete?detected/valid*100:null;
  return {complete,expectedShards:plan.length,completeShards,expectedFiles:expected.size,
    reportedFiles:reported.size,files,counts,detected,valid,invalid,score,
    targetMet:complete&&score>=90,errors};
}
