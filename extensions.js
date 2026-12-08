import {createVideoPlayer} from './src/index.js';
import {createNativeProvider} from './src/native.js';
import {mountVideoView} from './src/view.js';
import {createVideoSeries} from './src/series.js';
import {mountCollectionSelector} from './src/collection-view.js';
import {createAdController} from './src/ads.js';
import {createAdPlaylistCompletion} from './src/ads/playlist.js';
import {createLinearAdProvider} from './src/ads/linear.js';

const stage=document.querySelector('#extension-stage'),root=document.querySelector('#player');
const video=document.querySelector('#media'),adVideo=document.querySelector('#ad-media');
const adPanel=document.querySelector('#advertisement'),skipButton=document.querySelector('#skip-ad'),adTime=document.querySelector('#ad-time');
const errorMessage=document.querySelector('#demo-error');
const source=name=>'https://media.w3.org/2010/05/'+name+'/trailer.mp4';
const episode=(id,number,title,name)=>({id,number,title,source:{kind:'native',src:source(name)},poster:'https://media.w3.org/2010/05/'+name+'/poster.png'});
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
  errorMessage.textContent=error instanceof Error?error.message:String(error);
  errorMessage.hidden=false;
}
const ads=createAdController(player,{
  providers:[
    {id:'empty-example',playBreak:()=> 'no-fill'},
    createLinearAdProvider(adVideo,{resolveAds:()=>[{src:source('bunny'),skippableAfter:2}]})
  ],
  schedule:[{id:'pre',position:'pre'},{id:'mid',position:6},{id:'post',position:'post'}],
  onError:report,
  onContentEnded:createAdPlaylistCompletion(player,series,()=>ads.play())
});
const removeAds=player.use(ads.plugin);
function metadata(state){
  const item=state.currentEpisode;
  return {title:item?.title??'Choose an episode',subtitle:state.currentSeason&&item?'Season '+state.currentSeason.number+' · Episode '+item.number:'',previewSource:item?.source.src??null};
}
const view=mountVideoView(root,player,{
  video,...metadata(series.getState()),onPlay:()=>ads.play(),
  onPrevious:async()=>{if(!ads.getState().busy)await series.previousEpisode()},
  onNext:async()=>{if(!ads.getState().busy)await series.nextEpisode()}
});
const selector=mountCollectionSelector(document.querySelector('#series-controls'),series,{
  groupLabel:'Season',itemLabel:'Episode',groupPlaceholder:'Choose a season',itemPlaceholder:'Choose an episode',onError:report
});
let currentId=series.getCurrentEpisode()?.id,priorFocus=null;
const stopSeries=series.subscribe(state=>{
  if(state.pendingIndex!==null)return;
  if(state.currentEpisode?.id===currentId)return;
  currentId=state.currentEpisode?.id;
  video.poster=state.currentEpisode?.poster??'';
  view.setMetadata(metadata(state));
});
function updateAdTime(){
  const time=adVideo.currentTime;
  const ready=adVideo.readyState>=1&&adVideo.currentSrc===adVideo.src;
  const remaining=Math.max(0,Math.ceil(2-(Number.isFinite(time)?time:0)));
  skipButton.disabled=adPanel.hidden||!ready||remaining>0;
  skipButton.textContent=remaining>0?'Skip in '+remaining+'s':'Skip ad';
  adTime.textContent=Number.isFinite(adVideo.duration)&&adVideo.duration>0?'· '+Math.ceil(Math.max(0,adVideo.duration-time))+'s':'';
}
const updateAds=state=>{
  const show=state.phase==='playing';
  if(state.busy&&!root.inert&&root.contains(document.activeElement))priorFocus=document.activeElement;
  root.inert=state.busy;
  selector.setDisabled(state.busy);
  if(show&&adPanel.hidden){adPanel.hidden=false;adPanel.focus({preventScroll:true})}
  else if(!show&&!adPanel.hidden)adPanel.hidden=true;
  if(!state.busy&&priorFocus){
    if(document.activeElement===document.body||adPanel.contains(document.activeElement))priorFocus.focus({preventScroll:true});
    priorFocus=null;
  }
  updateAdTime();
};
const stopAds=ads.subscribe(updateAds);
updateAds(ads.getState());
const events=new AbortController();
for(const name of ['timeupdate','durationchange','loadedmetadata','emptied'])adVideo.addEventListener(name,updateAdTime,{signal:events.signal});
skipButton.addEventListener('click',()=>{void ads.skip().catch(report)},{signal:events.signal});
window.addEventListener('pagehide',event=>{
  if(event.persisted)return;
  events.abort();
  for(const destroy of [stopAds,stopSeries,selector.destroy,removeAds,view.destroy,series.destroy,player.destroy]){
    try{destroy()}catch(error){console.error(error)}
  }
});
