import {createVideoPlayer} from './src/index.js';
import {createNativeProvider} from './src/native.js';
import {mountVideoView} from './src/view.js';
import {createVideoSeries} from './src/series.js';
import {mountCollectionSelector} from './src/collection-view.js';
import {createAdController} from './src/ads.js';
import {createAdPlaylistCompletion} from './src/ads/playlist.js';
import {createLinearAdProvider} from './src/ads/linear.js';
import {createVideoHistory} from './src/history.js';
import {createSegmentSkip} from './src/segments.js';
import {createNextItemCountdown} from './src/countdown.js';
import {createVideoPreferences} from './src/preferences.js';
import {createVideoMediaSession} from './src/media-session.js';
import {createVideoQoE} from './src/plugins/qoe.js';

const stage=document.querySelector('#extension-stage'),root=document.querySelector('#player');
const video=document.querySelector('#media'),adVideo=document.querySelector('#ad-media');
const adPanel=document.querySelector('#advertisement'),skipButton=document.querySelector('#skip-ad'),adTime=document.querySelector('#ad-time');
const errorMessage=document.querySelector('#demo-error');
const progressLabel=document.querySelector('#episode-progress'),continueButton=document.querySelector('#continue-watching'),segmentButton=document.querySelector('#skip-segment');
const events=new AbortController();
const nextPanel=document.querySelector('#next-episode'),nextTitle=document.querySelector('#next-title'),nextCount=document.querySelector('#next-countdown'),nextAnnouncement=document.querySelector('#next-announcement');
const cancelNext=document.querySelector('#cancel-next'),playNext=document.querySelector('#play-next');
const source=name=>'https://media.w3.org/2010/05/'+name+'/trailer.mp4';
const episode=(id,number,title,name)=>({id,number,title,source:{kind:'native',src:source(name)},
  poster:'https://media.w3.org/2010/05/'+name+'/poster.png',
  segments:[{id:'sample-intro',kind:'intro',start:0,end:3,label:'Skip intro'}]});
const player=createVideoPlayer(createNativeProvider(video,{fullscreenTarget:stage}));
const series=createVideoSeries(player,{id:'demo-series',title:'Blender film collection',seasons:[
  {id:'season-1',number:1,title:'Season 1',episodes:[
    episode('s1e1',1,'Sintel','sintel'),episode('s1e2',2,'Big Buck Bunny','bunny')
  ]},
  {id:'season-2',number:2,title:'Season 2',episodes:[
    episode('s2e1',1,'Sintel — reprise','sintel')
  ]}
]},{initialItemId:'s1e1'});
function report(error){
  if(events.signal.aborted)return;
  errorMessage.textContent=error instanceof Error?error.message:String(error);
  errorMessage.hidden=false;
}
const countdown=createNextItemCountdown({delayMs:5000,onError:report});
const finishEpisode=createAdPlaylistCompletion(player,series,startPlayback,{beforeNext:countdown.wait});
const ads=createAdController(player,{
  providers:[
    {id:'empty-example',playBreak:()=> 'no-fill'},
    createLinearAdProvider(adVideo,{resolveAds:()=>[{src:source('bunny'),skippableAfter:2}]})
  ],
  schedule:[{id:'pre',position:'pre'},{id:'mid',position:6},{id:'post',position:'post'}],
  onError:report,
  async onContentEnded(context){
    try{await history.save()}catch(error){report(error)}
    if(!context.signal.aborted)await finishEpisode(context);
  }
});
const storage={
  getItem:key=>localStorage.getItem(key),
  setItem:(key,value)=>localStorage.setItem(key,value),
  removeItem:key=>localStorage.removeItem(key)
};
const preferences=createVideoPreferences({key:'demo-viewer',storage});
const history=createVideoHistory(player,series,{
  key:'demo-series',storage,
  blocked:()=>ads.getState().busy,onError:report,onChange:()=>renderHistory()
});
const removeHistory=player.use(history.plugin);
const removeAds=player.use(ads.plugin);
const diagnosticsDetails=document.querySelector('#qoe-details');
const diagnosticsFields=Object.fromEntries(['phase','resolution','playing','buffering','episodes','frames','reloads'].map(name=>[name,document.querySelector('#qoe-'+name)]));
function renderQoE(metrics){
  if(events.signal.aborted||!diagnosticsDetails.open)return;
  const diagnostic=metrics.diagnostics;
  const values={
    phase:metrics.phase==='blocked'?'Advertising':metrics.phase.replaceAll('-',' '),
    resolution:diagnostic?.width&&diagnostic?.height?diagnostic.width+' × '+diagnostic.height:'—',
    playing:metrics.observedPlayingSeconds.toFixed(1)+' s',
    buffering:metrics.observedRebufferingSeconds.toFixed(1)+' s',
    episodes:String(metrics.rebufferingEpisodes),
    frames:metrics.observedTotalFrames===null?'—':metrics.observedDroppedFrames+' / '+metrics.observedTotalFrames,
    reloads:String(metrics.transportReloads)
  };
  for(const [name,value] of Object.entries(values))if(diagnosticsFields[name].textContent!==value)diagnosticsFields[name].textContent=value;
}
const qoe=createVideoQoE(player,{blocked:()=>ads.getState().busy,onSnapshot:renderQoE,onError:error=>console.warn('QoE:',error)});
const removeQoE=player.use(qoe.plugin),stopQoEAds=ads.subscribe(()=>qoe.refresh());
diagnosticsDetails.addEventListener('toggle',()=>renderQoE(qoe.getMetrics()),{signal:events.signal});
function metadata(state){
  const item=state.currentEpisode;
  return {title:item?.title??'Choose an episode',subtitle:state.currentSeason&&item?'Season '+state.currentSeason.number+' · Episode '+item.number:'',previewSource:item?.source.src??null};
}
const view=mountVideoView(root,player,{
  video,...metadata(series.getState()),onPlay:startPlayback,
  async onPreferenceChanged(field){await preferences.capture(player,{fields:[field],signal:events.signal,blocked:()=>ads.getState().busy})},
  onPrevious:async()=>{if(!gated()){countdown.cancel();await series.previousEpisode()}},
  onNext:async()=>{if(!gated()){countdown.cancel();await series.nextEpisode()}}
});
const selector=mountCollectionSelector(document.querySelector('#series-controls'),series,{
  groupLabel:'Season',itemLabel:'Episode',groupPlaceholder:'Choose a season',itemPlaceholder:'Choose an episode',onSelected:()=>{countdown.cancel()},onError:report
});
let currentId=series.getCurrentEpisode()?.id,priorFocus=null,continuing=false,nextItem=null,starting=false,preferenceRevision=null;
let segmentSession=null,segmentBinding=null,segmentRead=null,segmentFrame=null,segmentDirty=false,segmentCandidate=null,segmentSkipping=false;
const gated=()=>continuing||starting||ads.getState().busy;
const systemGated=()=>gated()||series.getState().pendingIndex!==null;
async function systemNavigate(direction){
  if(events.signal.aborted||systemGated())return;
  const before=series.getState();
  if(direction===1?!before.canNext:!before.canPrevious)return;
  countdown.cancel();
  let accepted;
  try{accepted=await (direction===1?series.nextEpisode():series.previousEpisode())}
  catch(error){report(error);return}
  if(events.signal.aborted)return;
  const current=series.getState();
  if(accepted.revision!==before.revision+1||current.revision!==accepted.revision||
    current.pendingIndex!==null||!current.currentEpisode||current.currentSourceRevision!==player.sourceRevision||
    current.currentEpisode.id!==accepted.currentEpisode?.id)return;
  await startPlayback();
}
const systemMedia=createVideoMediaSession(player,{
  onPlay:startPlayback,blocked:systemGated,
  onNext:()=>systemNavigate(1),onPrevious:()=>systemNavigate(-1),
  async onSkipAd(){await ads.skip()},
  onError:error=>console.warn('Media Session:',error)
});
function publishSystemMetadata(state){
  const item=state.currentEpisode;
  systemMedia.setMetadata(item&&state.currentSourceRevision===player.sourceRevision?{
    title:item.title,album:state.series.title,
    artwork:item.poster?[{src:item.poster}]:[]
  }:null);
}
publishSystemMetadata(series.getState());
const removeSystemMedia=player.use(systemMedia.plugin);
let lastSystemGate=null;
function timeLabel(seconds){
  return Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
}
function renderHistory(){
  if(events.signal.aborted)return;
  try{
    const selected=series.getCurrentEpisode();
    const record=selected?history.get(selected.id):null;
    progressLabel.textContent=record?.completed?'Watched':record?'Saved at '+timeLabel(record.position)+' / '+timeLabel(record.duration):'No saved progress';
    nextItem=history.getContinueItem();
    continueButton.textContent=nextItem?'Continue watching':'No further episodes';
  }catch(error){nextItem=null;progressLabel.textContent='History unavailable';report(error)}
  updateGate();
}
function updateGate(){
  const blocked=gated(),systemBlocked=systemGated();
  if(systemBlocked!==lastSystemGate){lastSystemGate=systemBlocked;systemMedia.refresh()}
  if(blocked&&!root.inert&&root.contains(document.activeElement))priorFocus=document.activeElement;
  root.inert=blocked;
  selector.setDisabled(blocked);
  continueButton.disabled=blocked||!nextItem||!video.paused||series.getState().pendingIndex!==null;
  segmentButton.disabled=blocked||segmentSkipping;
  if(blocked||!segmentCandidate)segmentButton.hidden=true;
  else{segmentButton.textContent=segmentCandidate.label;segmentButton.hidden=false}
  if(!blocked&&priorFocus){
    if(document.activeElement===document.body||adPanel.contains(document.activeElement))priorFocus.focus({preventScroll:true});
    priorFocus=null;
  }
}
function refreshSegment(){
  if(events.signal.aborted)return;
  const state=series.getState(),item=state.currentEpisode;
  const binding=item&&state.pendingIndex===null&&state.currentSourceRevision===player.sourceRevision?item.id+':'+player.sourceRevision:null;
  if(binding!==segmentBinding){
    segmentSession?.destroy();segmentSession=null;segmentRead=null;segmentCandidate=null;segmentBinding=binding;
    if(binding)segmentSession=createSegmentSkip(player,item.segments,{blocked:gated});
    updateGate();
  }
  if(!segmentSession||gated()||segmentSkipping){segmentCandidate=null;updateGate();return}
  segmentDirty=true;
  if(segmentRead||segmentFrame!==null)return;
  segmentFrame=requestAnimationFrame(()=>{
    segmentFrame=null;
    const session=segmentSession;
    if(!session||gated()||segmentSkipping||events.signal.aborted)return;
    const token={};segmentRead=token;segmentDirty=false;
    void session.getCandidate().then(candidate=>{
      if(segmentRead===token&&session===segmentSession&&!events.signal.aborted&&!gated()){
        segmentCandidate=candidate;updateGate();
      }
    }).catch(error=>{if(segmentRead===token)report(error)}).finally(()=>{
      if(segmentRead===token){segmentRead=null;if(segmentDirty)refreshSegment()}
    });
  });
}
const stopSeries=series.subscribe(state=>{
  refreshSegment();updateGate();
  if(state.pendingIndex!==null)return;
  if(state.currentEpisode?.id!==currentId){
    currentId=state.currentEpisode?.id;
    video.poster=state.currentEpisode?.poster??'';
    view.setMetadata(metadata(state));
    publishSystemMetadata(state);
  }
  renderHistory();
});
const stopContent=player.subscribe(()=>{updateGate();refreshSegment()});
function updateAdTime(){
  const time=adVideo.currentTime;
  const ready=adVideo.readyState>=1&&adVideo.currentSrc===adVideo.src;
  const remaining=Math.max(0,Math.ceil(2-(Number.isFinite(time)?time:0)));
  const disabled=adPanel.hidden||!ready||remaining>0;
  const label=remaining>0?'Skip in '+remaining+'s':'Skip ad';
  const duration=adVideo.duration;
  const counter=Number.isFinite(duration)&&duration>0?'· '+Math.ceil(Math.max(0,duration-time))+'s':'';
  // Keep the focused/clicked control stable across repeated media observations.
  if(skipButton.disabled!==disabled)skipButton.disabled=disabled;
  if(skipButton.textContent!==label)skipButton.textContent=label;
  if(adTime.textContent!==counter)adTime.textContent=counter;
}
const updateAds=state=>{
  const show=state.phase==='playing';
  if(show&&adPanel.hidden){adPanel.hidden=false;adPanel.focus({preventScroll:true})}
  else if(!show&&!adPanel.hidden)adPanel.hidden=true;
  updateGate();refreshSegment();updateAdTime();
};
const stopAds=ads.subscribe(updateAds);
function waitForMedia(position,revision){
  return new Promise((resolve,reject)=>{
    const names=['loadedmetadata','durationchange','canplay','progress','error','emptied'];
    const finish=(callback,value)=>{
      clearTimeout(timer);
      for(const name of names)video.removeEventListener(name,check);
      events.signal.removeEventListener('abort',abort);
      callback(value);
    };
    const abort=()=>finish(reject,events.signal.reason??Error('Playback cancelled'));
    function check(){
      if(events.signal.aborted){abort();return}
      if(player.sourceRevision!==revision){finish(reject,Error('Selected episode changed'));return}
      if(video.error){finish(reject,Error(video.error.message||'Video could not be loaded'));return}
      if(video.currentSrc!==video.src||video.readyState<1||!(video.duration>0))return;
      if(position===null){finish(resolve);return}
      if(position>=video.duration){finish(reject,Error('Saved position is outside this video'));return}
      for(let i=0;i<video.seekable.length;i++)if(position>=video.seekable.start(i)&&position<video.seekable.end(i)){finish(resolve);return}
    }
    const timer=setTimeout(()=>finish(reject,Error(position===null?'Video metadata is not ready':'Saved position is not seekable yet')),15000);
    for(const name of names)video.addEventListener(name,check);
    events.signal.addEventListener('abort',abort,{once:true});check();
  });
}
async function startPlayback(){
  if(events.signal.aborted||starting||ads.getState().busy)return;
  const revision=player.sourceRevision;
  const current=()=>!events.signal.aborted&&player.sourceRevision===revision&&!player.sourceLoading;
  countdown.cancel();starting=true;updateGate();
  try{
    if(preferenceRevision!==revision){
      try{
        if(Object.values(preferences.get()).some(value=>value!==null)){
          await waitForMedia(null,revision);
          if(!current())return;
          const result=await preferences.apply(player,{signal:events.signal,blocked:()=>ads.getState().busy});
          if(!result.cancelled)preferenceRevision=revision;
        }else preferenceRevision=revision;
      }catch(error){if(current())report(error)}
    }
    if(current())await ads.play();
  }finally{starting=false;if(!events.signal.aborted){updateGate();refreshSegment()}}
}
async function continueWatching(){
  if(gated()||!nextItem||!video.paused)return;
  const target=nextItem;
  countdown.cancel();continuing=true;updateGate();
  try{
    const accepted=await series.selectEpisode(target.id);
    const revision=accepted.currentSourceRevision;
    const valid=()=>!events.signal.aborted&&series.getState().currentEpisode?.id===target.id&&series.getState().pendingIndex===null&&player.sourceRevision===revision;
    if(!valid())return;
    const record=history.get(target.id);
    if(record&&!record.completed){
      await waitForMedia(record.position,revision);
      if(!valid())return;
      if(await history.restore()===null)throw Error('Saved position could not be restored');
    }
    if(valid())await startPlayback();
  }catch(error){report(error)}
  finally{continuing=false;if(!events.signal.aborted){updateGate();refreshSegment()}}
}
continueButton.addEventListener('click',()=>{void continueWatching()},{signal:events.signal});
segmentButton.addEventListener('click',async()=>{
  if(gated()||!segmentSession||!segmentCandidate||segmentSkipping)return;
  const session=segmentSession,id=segmentCandidate.id;
  segmentSkipping=true;updateGate();
  try{await session.skip(id)}catch(error){report(error)}
  finally{segmentSkipping=false;segmentCandidate=null;if(!events.signal.aborted){updateGate();refreshSegment()}}
},{signal:events.signal});
for(const name of ['timeupdate','durationchange','loadedmetadata','emptied'])adVideo.addEventListener(name,updateAdTime,{signal:events.signal});
skipButton.addEventListener('click',()=>{void ads.skip().catch(report)},{signal:events.signal});
function renderCountdown(state){
  if(events.signal.aborted)return;
  if(state.phase==='waiting'){
    const opening=nextPanel.hidden;
    nextTitle.textContent=state.next.title||state.next.id;
    nextCount.textContent='Playing in '+state.remainingSeconds+'s';
    nextPanel.hidden=false;
    if(opening)nextAnnouncement.textContent='Next episode: '+nextTitle.textContent+'. Choose Cancel to stay on this episode.';
  }else if(!nextPanel.hidden){
    const focused=nextPanel.contains(document.activeElement);
    nextPanel.hidden=true;nextAnnouncement.textContent='';
    if(focused&&!root.inert)root.focus({preventScroll:true});
  }
}
const stopCountdown=countdown.subscribe(renderCountdown);
cancelNext.addEventListener('click',()=>countdown.cancel(),{signal:events.signal});
playNext.addEventListener('click',()=>countdown.advance(),{signal:events.signal});
renderHistory();updateAds(ads.getState());renderCountdown(countdown.getState());
window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  events.abort();
  if(segmentFrame!==null)cancelAnimationFrame(segmentFrame);
  segmentSession?.destroy();
  for(const destroy of [stopCountdown,countdown.destroy,stopQoEAds,removeQoE,stopAds,stopSeries,stopContent,removeSystemMedia,selector.destroy,removeAds,removeHistory,view.destroy,series.destroy,player.destroy]){
    try{destroy()}catch(error){console.error(error)}
  }
});
