import {createVideoPlayer} from '../src/index.js';
import {mountVideoView} from '../src/view.js';

export const expectedDisplayControls={
  missing:{disabled:[true,true],shortcut:false,labels:['Fullscreen','Picture in picture']},
  partial:{disabled:[true,false],shortcut:false,labels:['Fullscreen','Picture in picture']},
  known:{disabled:[false,false],shortcut:true,labels:['Fullscreen','Picture in picture']},
  active:{disabled:[false,false],shortcut:true,labels:['Exit fullscreen','Exit picture in picture']},
  failed:{disabled:[true,true],shortcut:false,labels:['Fullscreen','Picture in picture']},
  pending:{disabled:[true,true],shortcut:false,labels:['Fullscreen','Picture in picture']},
  recovered:{disabled:[false,false],shortcut:true,labels:['Fullscreen','Picture in picture']},
  admitted:[false,false,true,true,false,false],
  calls:['enter fullscreen','enter pip','exit fullscreen','exit pip'],
  subscriptions:0
};

export async function inspectDisplayControls(document){
  const window=document.defaultView;
  const root=document.createElement('div'),video=document.createElement('video');
  root.append(video);document.body.append(root);
  const listeners=new Set(),calls=[],admitted=[];
  const emit=()=>{for(const listener of [...listeners])listener()};
  let display={fullscreen:null,pictureInPicture:false};
  const provider={
    getState:()=>({paused:true,ended:false,currentTime:4,duration:20,playbackRate:1}),
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},loadSource(){},
    play(){},pause(){},
    requestFullscreen(){calls.push('enter fullscreen');display.fullscreen=true;emit()},
    exitFullscreen(){calls.push('exit fullscreen');display.fullscreen=false;emit()},
    requestPictureInPicture(){calls.push('enter pip');display.pictureInPicture=true;emit()},
    exitPictureInPicture(){calls.push('exit pip');display.pictureInPicture=false;emit()}
  };
  const player=createVideoPlayer(provider,{dynamicCapabilities:true});
  const view=mountVideoView(root,player,{video,autoChapters:false,hideDelay:0});
  const fullscreen=root.querySelector('[data-vp=fullscreen]'),pip=root.querySelector('[data-vp=pip]');
  const frame=()=>new Promise(resolve=>window.requestAnimationFrame(resolve));
  const settle=async()=>{await frame();await frame();await frame()};
  const inspect=()=>({disabled:[fullscreen.disabled,pip.disabled],shortcut:root.getAttribute('aria-keyshortcuts').split(' ').includes('F'),
    labels:[fullscreen.getAttribute('aria-label'),pip.textContent]});
  const click=button=>button.dispatchEvent(new window.MouseEvent('click',{bubbles:true}));
  const shortcut=()=>{
    const event=new window.KeyboardEvent('keydown',{key:'f',bubbles:true,cancelable:true});
    root.dispatchEvent(event);admitted.push(event.defaultPrevented);
  };
  try{
    await settle();const missing=inspect();
    click(fullscreen);click(pip);shortcut();
    provider.getDisplayState=()=>display;emit();await settle();
    const partial=inspect();click(fullscreen);shortcut();
    display={fullscreen:false,pictureInPicture:false};emit();await settle();
    const known=inspect();shortcut();click(pip);await settle();
    const active=inspect();shortcut();click(pip);await settle();
    provider.getDisplayState=()=>{throw new Error('Display state unavailable')};emit();await settle();
    const failed=inspect();click(fullscreen);click(pip);shortcut();
    let resolve;
    const wait=new Promise(r=>{resolve=r});
    provider.getDisplayState=()=>wait;
    await player.loadSource({kind:'custom',src:'replacement'});
    await settle();const pending=inspect();click(fullscreen);click(pip);shortcut();
    resolve({fullscreen:false,pictureInPicture:false});await settle();
    const recovered=inspect();
    view.destroy();player.destroy();
    return {missing,partial,known,active,failed,pending,recovered,admitted,calls,subscriptions:listeners.size};
  }finally{view.destroy();player.destroy();root.remove()}
}
