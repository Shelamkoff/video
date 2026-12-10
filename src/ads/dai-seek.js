function time(value){
  return Number.isFinite(value)&&value>=0;
}
function cue(value){
  if(!value)throw new TypeError('Invalid DAI cue point');
  const {start,end,played}=value;
  if(!time(start)||!time(end)||end<=start||typeof played!=='boolean')throw new TypeError('Invalid DAI cue point');
  return Object.freeze({start,end,played});
}
function same(a,b){return !!a&&!!b&&a.start===b.start&&a.end===b.end}

export class DaiSeekUnavailableError extends Error {
  constructor(message){super(message);this.name='DaiSeekUnavailableError'}
}

/**
 * One owned VOD session's seek policy. SDK cuepoints are the authority.
 * The controller never starts playback or reports impressions.
 */
export function createDaiSeekPolicy({
  getDuration,getPosition,isVod,isSeeking,isAd,isUsable,isSeekable,previousCuePoint,seek,onChange=()=>{},onError=()=>{}
}){
  let points=null,pending=null,closed=false,writing=false,planning=false,cueGeneration=0;
  const report=error=>{try{onError(error)}catch{/* Host observations cannot own seeking. */}};
  const notify=()=>{try{onChange()}catch(error){report(error)}};
  function ready(){
    const announced=points;
    if(closed||announced===null||!isUsable()||!isVod())return false;
    const duration=getDuration();
    // All readiness checks must describe the same live cue observation.
    return !closed&&points===announced&&time(duration)&&duration>0;
  }
  function getState(){
    return Object.freeze({
      ready:ready(),pending:pending!==null,target:pending?.target??null,
      break:pending?.point??null,cuePoints:points
    });
  }
  function updateCuePoints(input){
    if(closed)return;
    const generation=++cueGeneration;
    const current=()=>!closed&&cueGeneration===generation;
    try{
      if(!Array.isArray(input))throw new TypeError('Expected DAI cue points');
      const sorted=Array.from(input,cue).sort((a,b)=>a.start-b.start);
      if(!current())return;
      for(let i=1;i<sorted.length;i++)if(sorted[i-1].end>sorted[i].start)throw new TypeError('Overlapping DAI cue points');
      points=Object.freeze(sorted);
      if(pending&&!sorted.some(point=>same(point,pending.point)))pending=null;
    }catch(error){
      if(!current())return;
      points=null;pending=null;report(error);
    }
    if(current())notify();
  }
  function fresh(point,current){
    // Probe inside the cue first. Some SDK boundaries treat the end as
    // exclusive; use a second probe at the end if the first is inconclusive.
    const probes=[point.start+(point.end-point.start)/2,point.end];
    try{
      for(const probe of probes){
        if(!current())return null;
        const observed=previousCuePoint(probe);
        if(!current())return null;
        if(observed==null)continue;
        const normalized=cue(observed);
        if(same(normalized,point))return normalized;
      }
      throw new DaiSeekUnavailableError('DAI cue point status could not be verified');
    }catch(error){
      // A failed probe may belong to a superseded operation or cue list.
      if(!current())return null;
      throw error;
    }
  }
  function plan(target,announced,expected){
    const current=()=>!closed&&points===announced&&pending===expected;
    if(!ready()||points!==announced)throw new DaiSeekUnavailableError('DAI VOD cue points are not ready');
    if(!time(target)||target>getDuration())throw new RangeError('DAI seek target is outside the stream');
    // Cross-check the latest SDK cue point against the announced geometry.
    // Unknown or changed metadata must not become permission to skip.
    const observed=previousCuePoint(target);
    if(!current())throw new DaiSeekUnavailableError('DAI seek decision is no longer current');
    if(observed!=null){
      const latest=cue(observed);
      if(!announced.some(point=>same(point,latest))||latest.start>target)throw new DaiSeekUnavailableError('DAI cue point list changed');
    }
    for(const point of announced){
      if(point.start>=target)break;
      const value=fresh(point,current);
      if(!value||!current())throw new DaiSeekUnavailableError('DAI seek decision is no longer current');
      if(!value.played)return {target,point:value,breakActive:false,started:false,ended:false};
    }
    return null;
  }
  function issue(destination,operation,announced,expected){
    if(!ready()||!isSeekable(destination))throw new DaiSeekUnavailableError('DAI seek destination is not available');
    const duration=getDuration();
    // The SDK queries and seekable-range check can outlive a duration update.
    // Validate the final destination and the entire deferred request again.
    if(!time(duration)||duration===0||destination>duration||(operation?.target??destination)>duration)
      throw new DaiSeekUnavailableError('DAI seek destination is not available');
    if(isAd()||isSeeking()||!isUsable()||!isVod()||closed||points!==announced||pending!==expected)
      throw new DaiSeekUnavailableError('DAI seek decision is no longer current');
    pending=operation;writing=true;
    try{seek(destination)}
    catch(error){pending=null;throw error}
    finally{writing=false;if(!closed)notify()}
  }
  function request(target){
    if(closed)throw new DaiSeekUnavailableError('DAI session is not available');
    if(writing||planning||pending)throw new DaiSeekUnavailableError('A DAI seek is already pending');
    planning=true;
    try{
      if(!isUsable())throw new DaiSeekUnavailableError('DAI session is not available');
      if(isSeeking())throw new DaiSeekUnavailableError('A DAI seek is already pending');
      if(isAd())throw new DaiSeekUnavailableError('DAI ad period owns seeking');
      if(!ready())throw new DaiSeekUnavailableError('DAI VOD cue points are not ready');
      const announced=points,position=getPosition();
      if(!time(position)||position>getDuration())throw new DaiSeekUnavailableError('DAI position is not available');
      // An SDK ad-state notification can lag a native media event.
      if(announced.some(point=>position>point.start&&position<point.end))throw new DaiSeekUnavailableError('Current position lies inside a DAI ad break');
      const operation=plan(target,announced,null);
      const destination=operation?.point.start??target;
      issue(destination,operation,announced,null);
    }finally{planning=false}
  }
  function cancel(){
    if(!pending)return false;
    pending=null;notify();return true;
  }
  function observeBreakPosition(operation){
    if(!operation.breakActive||operation.ended||!isAd())return;
    const position=getPosition();
    // An SDK start event may slightly precede the media clock boundary.
    // Require actual position in the selected cue while the SDK break
    // remains active, not a tolerance or an unrelated completion event.
    if(time(position)&&position>=operation.point.start&&position<operation.point.end)operation.started=true;
  }
  function breakStarted(){
    const operation=pending;
    if(!operation)return;
    operation.breakActive=true;
    observeBreakPosition(operation);
  }
  function breakEnded(){
    if(pending)pending.breakActive=false;
    if(pending?.started)pending.ended=true;
  }
  function advance(){
    const operation=pending;
    if(closed||writing||planning||!operation)return;
    planning=true;
    try{
      if(!ready()){cancel();return}
      const announced=points;
      const current=()=>!closed&&points===announced&&pending===operation;
      observeBreakPosition(operation);
      if(!operation.ended||isAd()||isSeeking())return;
      const position=getPosition();
      if(!time(position)||position<operation.point.end)return;
      // The SDK may publish its played flag after AD_BREAK_ENDED. Wait
      // until an observed update confirms it; never synthesize completion.
      if(!fresh(operation.point,current)?.played)return;
      if(pending!==operation||closed||points!==announced)return;
      if(operation.target<=position){pending=null;notify();return}
      let next;
      try{next=plan(operation.target,announced,operation)}
      catch(error){
        // A superseded plan is not a failure of the still-pending seek.
        if(!current())return;
        throw error;
      }
      if(next&&next.point.start<=operation.point.start)throw new DaiSeekUnavailableError('DAI snapback did not advance');
      issue(next?.point.start??operation.target,next,announced,operation);
    }catch(error){
      if(pending===operation){pending=null;notify()}
      report(error);
    }finally{planning=false}
  }
  return Object.freeze({
    getState,updateCuePoints,request,cancel,breakStarted,breakEnded,advance,
    dispose(){closed=true;points=null;pending=null}
  });
}
