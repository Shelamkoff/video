import { createVideoChapters, observeNativeChapters } from './chapters.js';

const mounted = new WeakSet();
const buttonIcons = new WeakMap();
let nextMenuId = 0;
function menuId(document) {
  let id;
  do { id = 'video-settings-' + (++nextMenuId); } while (document.getElementById(id));
  return id;
}

const icons = {
  back: '<path d="m15 4-8 8 8 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  play: '<path d="M7 4.5 20 12 7 19.5Z"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx=".8"/><rect x="14" y="4.5" width="4" height="15" rx=".8"/>',
  previous: '<rect x="4" y="4.5" width="2.4" height="15" rx=".6"/><path d="m20 4.5-13 7.5L20 19.5Z"/>',
  next: '<rect x="17.6" y="4.5" width="2.4" height="15" rx=".6"/><path d="M4 4.5 17 12 4 19.5Z"/>',
  volume: '<path d="M3 9h4l5-4v14l-5-4H3Z"/><path d="M15 8.5a5 5 0 0 1 0 7m3-10a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  mute: '<path d="M3 9h4l5-4v14l-5-4H3Z"/><path d="m15 9 6 6m0-6-6 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  fullscreen: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  minimize: '<path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  more: '<circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/>'
};

function setIcon(button, name, label) {
  button.innerHTML = '<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="currentColor">' + icons[name] + '</svg>';
  button.setAttribute('aria-label', label);
  button.title = label;
  buttonIcons.set(button,name);
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '–:––';
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + rest : minutes + ':' + rest;
}

function setText(element,value) {
  if(element.textContent!==value)element.textContent=value;
}
function setAttribute(element,name,value) {
  if(element.getAttribute(name)!==value)element.setAttribute(name,value);
}

function setLabel(button, icon, label) {
  if (buttonIcons.get(button)!==icon || button.getAttribute('aria-label')!==label) setIcon(button, icon, label);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function createOption(document, value, label) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  return option;
}

/**
 * Mount a native-video control surface. The root, video, and player are borrowed.
 * Do not mount over third-party embeds that prohibit overlays.
 */
export function mountVideoView(root, player, options) {
  const { video, onBack, onPrevious, onNext, onPlay, onPreferenceChanged, hideDelay = 3000, doubleTapSeek = 10, autoChapters = true, chapterLanguage, accessibleLabel = 'Video player', settingsRefreshInterval = 1000 } = options;
  if (!root || !video || video.parentElement !== root || video.localName !== 'video') {
    throw new TypeError('The root must contain the supplied video element');
  }
  if (mounted.has(root)) throw new Error('A video view is already mounted here');
  if (onPlay !== undefined && typeof onPlay !== 'function') throw new TypeError('onPlay must be a function');
  if (onPreferenceChanged !== undefined && typeof onPreferenceChanged !== 'function') throw new TypeError('onPreferenceChanged must be a function');
  if (!Number.isFinite(hideDelay) || hideDelay < 0) throw new RangeError('hideDelay must be nonnegative and finite');
  if (!Number.isFinite(doubleTapSeek) || doubleTapSeek < 0) throw new RangeError('doubleTapSeek must be finite and nonnegative');
  if (typeof autoChapters !== 'boolean') throw new TypeError('autoChapters must be boolean');
  if (chapterLanguage !== undefined && typeof chapterLanguage !== 'string') throw new TypeError('chapterLanguage must be a string');
  if (typeof accessibleLabel !== 'string' || !accessibleLabel.trim()) throw new TypeError('accessibleLabel must be nonempty');
  if (!Number.isFinite(settingsRefreshInterval) || settingsRefreshInterval < 250 || settingsRefreshInterval > 60000) throw new RangeError('settingsRefreshInterval must be 250–60000 ms');
  const document = root.ownerDocument;
  const window = document.defaultView;
  // Document-level focus is retargeted to a shadow host. The view owns
  // controls in its current tree, including a closed shadow root.
  const focusedElement = () => root.getRootNode().activeElement ?? null;
  const events = new window.AbortController();
  const originalControls = video.controls;
  const originalClass = root.classList.contains('vp-player');
  const originalTabindex = root.getAttribute('tabindex');
  const addedAttributes = new Map();
  function defaultAttribute(name,value) {
    if (!root.hasAttribute(name)) { root.setAttribute(name,value); addedAttributes.set(name,value); }
  }
  const layer = document.createElement('div');
  layer.className = 'vp-layer';
  // Native ranges and selects reflect controller state rather than a host
  // form. Keep them out of form reset without affecting consumer slots.
  layer.innerHTML = `
    <div class="vp-top">
      <button type="button" class="vp-button" data-vp="back"></button>
      <div class="vp-heading"><div class="vp-title" data-vp="title"></div><div class="vp-subtitle" data-vp="subtitle"></div></div>
    </div>
    <div class="vp-status" data-vp="status" role="status" aria-live="polite" hidden></div>
    <div class="vp-loading" data-vp="loading" role="status" aria-live="polite" hidden><span class="vp-spinner" aria-hidden="true"></span><span class="vp-sr-only">Loading video</span></div>
    <div class="vp-gesture" data-vp="gesture" aria-hidden="true" hidden></div>
    <div class="vp-bottom">
      <div class="vp-timeline" data-vp="timeline">
        <div class="vp-times"><span data-vp="current">0:00</span><span data-vp="duration">–:––</span><button type="button" class="vp-live" data-vp="go-live" aria-label="Go live" hidden>LIVE</button></div>
        <div class="vp-track">
          <div class="vp-buffered" data-vp="buffered" aria-hidden="true"></div>
          <div class="vp-played" data-vp="played" aria-hidden="true"></div>
          <div class="vp-markers" data-vp="markers" aria-hidden="true"></div>
          <input type="range" form="" min="0" max="1" step="any" value="0" class="vp-range vp-seek" data-vp="seek" aria-label="Seek" disabled>
          <div class="vp-preview" data-vp="preview" aria-hidden="true" hidden>
            <div class="vp-preview-image" data-vp="preview-image" hidden><img alt="" decoding="async" data-vp="preview-img"></div>
            <span data-vp="preview-time"></span>
            <span class="vp-preview-chapter" data-vp="preview-chapter" hidden></span>
          </div>
        </div>
      </div>
      <div class="vp-controls">
        <div class="vp-group vp-left">
          <button type="button" class="vp-button" data-vp="mute"></button>
          <input class="vp-range vp-volume" type="range" form="" min="0" max="1" step=".01" value="1" data-vp="volume" aria-label="Volume">
          <div class="vp-slot" data-vp="leading"></div>
        </div>
        <div class="vp-group vp-center">
          <button type="button" class="vp-button" data-vp="previous"></button>
          <button type="button" class="vp-button vp-main" data-vp="play" disabled></button>
          <button type="button" class="vp-button" data-vp="next"></button>
        </div>
        <div class="vp-group vp-right">
          <div class="vp-slot" data-vp="trailing"></div>
          <button type="button" class="vp-button" data-vp="fullscreen"></button>
          <button type="button" class="vp-button" data-vp="settings" aria-expanded="false"></button>
          <div class="vp-menu" data-vp="menu" role="group" aria-label="Playback settings" hidden>
            <label data-vp="chapters-row" hidden>Chapter <select form="" aria-label="Chapter" data-vp="chapter"></select></label>
            <label data-vp="rate-row">Speed <select form="" aria-label="Playback speed" data-vp="rate"></select></label>
            <label data-vp="quality-row">Quality <select form="" aria-label="Quality" data-vp="quality"></select></label>
            <label data-vp="audio-row">Audio <select form="" aria-label="Audio track" data-vp="audio"></select></label>
            <label data-vp="captions-row">Subtitles <select form="" aria-label="Subtitles" data-vp="captions"></select></label>
            <button type="button" data-vp="pip">Picture in picture</button>
          </div>
        </div>
      </div>
    </div>`;
  const find = name => layer.querySelector('[data-vp="' + name + '"]');
  const back = find('back'), previous = find('previous'), next = find('next');
  const play = find('play'), mute = find('mute'), volume = find('volume'), fullscreen = find('fullscreen');
  const seek = find('seek'), played = find('played'), buffered = find('buffered');
  const current = find('current'), duration = find('duration'), status = find('status'), loading = find('loading'), goLive = find('go-live');
  const menu = find('menu'), settings = find('settings'), pip = find('pip');
  const rate = find('rate'), quality = find('quality'), captions = find('captions'), audio = find('audio');
  const preview = find('preview'), previewTime = find('preview-time');
  const timeline = find('timeline');
  const previewImage = find('preview-image'), previewImg = find('preview-img');
  const markers = find('markers'), chapterSelect = find('chapter'), previewChapter = find('preview-chapter');
  const listen = (target, type, listener) => target.addEventListener(type, listener, { signal: events.signal });
  let active = true;
  let unsubscribe = () => {};
  let errorSubscription = null, errorSupport = null;
  let state = null;
  let display = null;
  let bounds = null;
  let scrubbing = false;
  let seekPointer = null, seekDraftEpoch = null;
  const volumePointers = new Set();
  let volumeNeedsReconcile = false;
  const pendingReads = new Map();
  const dirtyReads = new Set();
  let latestState = null, latestTimeline = null, latestDisplay = null;
  let renderTicket = null;
  const readers = new Map([['state',()=>player.getState()]]);
  const optionalReaders = [
    ['timeline','timeline',()=>player.getTimeline()],
    ['display','displayState',()=>player.getDisplayState()]
  ];
  let capabilitiesDirty = true;
  let refreshFrame = null;
  let mediaEpoch = 0;
  let observedRevision = player.sourceRevision;
  let hideTimer;
  let focusTimer;
  let previewTimer;
  let requestedPreview = null;
  let previewFraction = .5;
  let previewMedia = null, previewResize = null, previewResizeFrame = null;
  let previewSource = null;
  let loadedPreviewSource = null;
  let previewVideo = null;
  let thumbnails = null;
  let activeThumbnail = null;
  let menuRevision = 0;
  let menuEvents = null;
  let menuTimer;
  const pendingSettings = new Map();
  let rateSettlement = null;
  const settingReads = new Map();
  const settingModes = new Map();
  const settingControls = [rate,quality,audio,captions];
  let controlCapabilities = null;
  const controlKeys = ['seek','mute','volume','fullscreen','pictureInPicture','playbackRate',
    'playbackRates','qualities','qualitySelection','audioTracks','audioTrackSelection','textTracks','textTrackSelection'];
  let bufferSignature = '';
  let indexedChapters = null;
  let indexedStart;
  let indexedEnd;
  let indexedSeek;
  let availableChapters = [];
  let chapterOptions = [];
  let lastMenuChapter = null, chapterRequest = null;
  let chapters = createVideoChapters();
  let stopChapters = null;
  let hovering = false;
  let touchStart = null;
  let lastTap = null;
  let lastTouchEnd = -Infinity;
  let gestureTimer;
  const gesture = find('gesture');

  let fatalPlaybackError=false;
  function clearStatus(force=false) {
    if(fatalPlaybackError&&!force)return;
    fatalPlaybackError=false;status.hidden=true;
  }

  function report(error, fatal=false) {
    if (!active || fatalPlaybackError&&!fatal) return;
    if(fatal)fatalPlaybackError=true;
    status.textContent = error instanceof Error ? error.message : String(error);
    status.hidden = false;
    loading.hidden = true;
    showControls();
  }

  function notifyPreference(field,current){
    if(!field||!onPreferenceChanged||!current())return;
    const failed=error=>{if(current())report(error)};
    try{Promise.resolve(onPreferenceChanged(field)).catch(failed)}catch(error){failed(error)}
  }

  function run(action, {navigation=false,preference} = {}) {
    if (!active) return;
    clearStatus();
    const revision = player.sourceRevision, epoch = mediaEpoch;
    const currentSource=()=>active&&revision===player.sourceRevision&&epoch===mediaEpoch;
    const finished=()=>{
      requestRefresh();
    };
    const failed = error => {
      if(active && (navigation || currentSource())) report(error);
      finished();
    };
    try {
      Promise.resolve(action()).then(()=>{notifyPreference(preference,currentSource);finished()},failed);
    } catch (error) {
      failed(error);
    }
  }

  function clearHide() {
    window.clearTimeout(hideTimer);
  }

  function showControls() {
    if (!active) return;
    layer.classList.remove('vp-idle');
    clearHide();
    if (hideDelay && state?.paused === false && !state.ended && !hovering && !scrubbing && menu.hidden && !layer.contains(focusedElement()) && status.hidden) {
      hideTimer = window.setTimeout(() => {
        if (active && state?.paused === false && !layer.contains(focusedElement()) && menu.hidden && !hovering && !scrubbing) layer.classList.add('vp-idle');
      }, hideDelay);
    }
  }

  function stopMenuRefresh() {
    window.clearTimeout(menuTimer);menuTimer=undefined;
    settingReads.clear();
  }

  function cancelFocusReview() {
    window.clearTimeout(focusTimer);
    focusTimer = undefined;
  }

  function reviewFocusAfterTransition() {
    cancelFocusReview();
    const revision = menu.hidden ? null : menuRevision;
    // During a trusted focus change, a microtask can run between focusout
    // and the browser's subsequent focusin. Wait for the settled focus so
    // a control within the disclosure is not hidden before it receives it.
    focusTimer = window.setTimeout(() => {
      focusTimer = undefined;
      if (!active) return;
      const focused = focusedElement();
      if (revision !== null && revision === menuRevision && !menu.hidden && !menu.contains(focused) && focused !== settings) closeMenu();
      showControls();
    }, 0);
  }

  function closeMenu(returnFocus = false) {
    menuRevision++;
    cancelFocusReview();
    stopMenuRefresh();
    lastMenuChapter = null;
    chapterRequest = null;
    const focused=menu.contains(focusedElement());
    menuEvents?.abort();
    menuEvents=null;
    menu.hidden = true;
    settings.setAttribute('aria-expanded', 'false');
    if ((returnFocus||focused)&&!settings.hidden) settings.focus({preventScroll:true});
    showControls();
  }

  function openMenu() {
    cancelFocusReview();
    menu.hidden=false;
    settings.setAttribute('aria-expanded','true');
    menuEvents=new window.AbortController();
    // A document listener cannot recover the internal path of a closed
    // shadow tree. Classify the gesture inside the view before it bubbles
    // to the document, which still owns outside-click dismissal.
    const inside=new WeakSet();
    root.addEventListener('pointerdown',event=>{
      const path=event.composedPath();
      if(path.includes(menu)||path.includes(settings))inside.add(event);
    },{capture:true,signal:menuEvents.signal});
    document.addEventListener('pointerdown',event=>{
      if(!inside.delete(event))closeMenu();
    },{signal:menuEvents.signal});
    showControls();
    void populateMenu(true);
  }

  function selectOptionsMatch(select, options) {
    return select.options.length === options.length && options.every(([value,label],index)=>
      select.options[index].value===value&&select.options[index].textContent===label);
  }

  function setSelect(select, options, selected) {
    const focused = focusedElement() === select;
    if (!selectOptionsMatch(select,options)) {
      select.replaceChildren(...options.map(([value, label]) => createOption(document, value, label)));
    }
    const value=String(selected ?? '');
    if(select.value!==value)select.value=value;
    select.disabled=options.length===0||pendingSettings.has(select);
    select.removeAttribute('aria-busy');
    if (focused && focusedElement() !== select&&!select.disabled) select.focus();
  }

  function scheduleMenuRefresh() {
    window.clearTimeout(menuTimer);
    if(active&&!menu.hidden)menuTimer=window.setTimeout(()=>{menuTimer=undefined;void populateMenu()},settingsRefreshInterval);
  }

  function settingMode(select,c) {
    if(select===rate)return c.playbackRate?(c.playbackRates?'rates':'default'):null;
    if(select===quality)return c.qualities&&c.qualitySelection?'available':null;
    if(select===audio)return c.audioTracks&&c.audioTrackSelection?'available':null;
    if(select===captions)return c.textTracks&&c.textTrackSelection?'available':null;
    return null;
  }

  function canToggleFullscreen(c) {
    return c.fullscreen&&c.displayState&&typeof display?.fullscreen==='boolean';
  }

  function canTogglePiP(c) {
    return c.pictureInPicture&&c.displayState&&typeof display?.pictureInPicture==='boolean';
  }

  function syncDisplayControls(c) {
    fullscreen.disabled=!canToggleFullscreen(c);
    pip.disabled=!canTogglePiP(c);
    const shortcuts=['Space','K',...(c.mute?['M']:[]),...(!fullscreen.disabled?['F']:[]),...(c.seek?['ArrowLeft','ArrowRight']:[])].join(' ');
    const owned=addedAttributes.get('aria-keyshortcuts');
    if(owned!==undefined&&root.getAttribute('aria-keyshortcuts')===owned){
      setAttribute(root,'aria-keyshortcuts',shortcuts);
      addedAttributes.set('aria-keyshortcuts',shortcuts);
    }
  }

  function syncControls(c) {
    syncDisplayControls(c);
    if(controlCapabilities&&controlKeys.every(key=>controlCapabilities[key]===c[key]))return;
    controlCapabilities=c;
    mute.hidden=!c.mute;volume.hidden=!c.volume;fullscreen.hidden=!c.fullscreen;pip.hidden=!c.pictureInPicture;
    mute.disabled=!c.mute||state?.muted==null;
    volume.disabled=!c.volume||state?.volume==null;
    seek.disabled=!c.seek||!bounds;
    if(!c.seek)scrubbing=false;
    let settingsChanged=false;
    for(const select of settingControls){
      const mode=settingMode(select,c);
      if(settingModes.get(select)===mode)continue;
      settingModes.set(select,mode);settingsChanged=true;
      if(select===rate&&mode===null)rateSettlement=null;
      settingReads.delete(select);
      select.parentElement.hidden=mode===null;
      select.replaceChildren();select.disabled=true;
      select.removeAttribute('aria-busy');
      // Keep admitted commands reserved until their acknowledgement, even
      // if their capability temporarily disappears.
      if(!pendingSettings.has(select))select.removeAttribute('aria-disabled');
    }
    updateChapters(c);
    if(settingsChanged&&!menu.hidden)populateMenu();
  }

  function updateSetting(select, action, preference) {
    if(!active||select.disabled||settingMode(select,player.capabilities)===null)return;
    if(pendingSettings.has(select)){select.value=pendingSettings.get(select).value;return}
    const token={value:select.value};
    if(select===rate)rateSettlement=null;
    settingReads.delete(select);
    const epoch=mediaEpoch,revision=player.sourceRevision;
    pendingSettings.set(select,token);
    // Keep focus on the control while a command is pending. A native disabled
    // select can lose focus and close the disclosure in some browsers.
    select.setAttribute('aria-disabled','true');
    select.setAttribute('aria-busy','true');
    const chosen=select.value;
    clearStatus();
    const currentSource=()=>active&&epoch===mediaEpoch&&revision===player.sourceRevision;
    const current=()=>currentSource()&&pendingSettings.get(select)===token;
    const done=error=>{
      if(!current())return;
      pendingSettings.delete(select);
      // Rate selection is observed through the coalesced state reader, not
      // an independent active-choice query. A cached state can predate the
      // acknowledgement even when the native command already took effect.
      if(select===rate)rateSettlement={value:token.value,observed:false};
      select.removeAttribute('aria-disabled');
      select.removeAttribute('aria-busy');
      if(error!==undefined)report(error);
      else notifyPreference(preference,currentSource);
      requestRefresh();
      if(!menu.hidden)populateMenu()
    };
    try{Promise.resolve(action(chosen)).then(()=>done(),error=>done(error??Error('Settings command failed')))}
    catch(error){done(error)}
  }

  function populateMenu(initial = false, settledRate = null) {
    if(!active||menu.hidden)return;
    const revision = menuRevision;
    const sourceRevision=player.sourceRevision, epoch=mediaEpoch;
    const valid = () => active && !menu.hidden && revision === menuRevision && sourceRevision===player.sourceRevision && epoch===mediaEpoch;
    const c = player.capabilities;
    updateChapters();
    if(initial){
      for(const select of [rate,quality,audio,captions]){
        if(pendingSettings.has(select)||select===rate&&rateSettlement)continue;
        select.replaceChildren();select.disabled=true;
        if(!select.parentElement.hidden)select.setAttribute('aria-busy','true');
      }
    }
    // A stalled read must not stop other settings from refreshing. Each
    // field has its own single outstanding read within the current menu.
    const add=(select,read,apply)=>{
      if(pendingSettings.has(select)||settingReads.has(select))return;
      const ticket={},mode=settingMode(select,c);
      settingReads.set(select,ticket);
      const current=()=>valid()&&settingReads.get(select)===ticket&&!pendingSettings.has(select)&&
        settingMode(select,player.capabilities)===mode;
      void (async()=>{
        try{
          const values=await read();
          if(current())apply(values);
        }catch(error){
          if(current()){
            select.disabled=true;select.replaceChildren();select.removeAttribute('aria-busy');
            if(initial)report(error);
          }
        }finally{
          if(settingReads.get(select)===ticket)settingReads.delete(select);
        }
      })();
    };
    if (c.playbackRate&&!rateSettlement) add(rate,()=>c.playbackRates?player.getPlaybackRates():Promise.resolve([.25,.5,.75,1,1.25,1.5,1.75,2]),rates=>{
      // A newer focused draft belongs to the user, not the retired command.
      if(settledRate&&focusedElement()===rate&&rate.value!==settledRate.value)return;
      const values = [...new Set([...rates, state?.playbackRate].filter(value => Number.isFinite(value) && value > 0))].sort((a, b) => a - b);
      setSelect(rate, values.map(value => [String(value), value === 1 ? 'Normal' : value + '×']), state?.playbackRate);
    });
    if (!settledRate&&c.qualities && c.qualitySelection) add(quality,()=>player.getQualities(),values=>{
      find('quality-row').hidden=values.length===0;
      setSelect(quality, values.map(item => [item.id, item.label]), values.find(item => item.active)?.id);
    });
    if (!settledRate&&c.audioTracks && c.audioTrackSelection) add(audio,()=>player.getAudioTracks(),values=>{
      find('audio-row').hidden=values.length<2;
      setSelect(audio, values.map(item => [item.id, item.label || item.language]), values.find(item => item.active)?.id);
    });
    if (!settledRate&&c.textTracks && c.textTrackSelection) add(captions,()=>player.getTextTracks(),values=>{
      find('captions-row').hidden=values.length===0;
      setSelect(captions, [['', 'Off'], ...values.map(item => [item.id, item.label || item.language])], values.find(item => item.active)?.id ?? '');
    });
    scheduleMenuRefresh();
  }


  function positionPreview(box = seek.getBoundingClientRect()) {
    const width = Math.min(preview.offsetWidth, box.width);
    preview.style.left = clamp(previewFraction * box.width, width / 2, box.width - width / 2) + 'px';
  }

  function fitPreviewMedia() {
    if (!previewMedia || requestedPreview === null || preview.hidden) return;
    const {element, ratio} = previewMedia;
    const rootBox = root.getBoundingClientRect(), previewBox = preview.getBoundingClientRect();
    const seekScale = seek.offsetHeight ? seek.getBoundingClientRect().height / seek.offsetHeight || 1 : 1;
    const style = window.getComputedStyle(element);
    const mediaHeight = element.hidden ? 0 : element.getBoundingClientRect().height;
    // The preview is bottom-anchored. Reserve the actual rendered time and
    // chapter text (including wrapping) and the existing media spacing first.
    const margin = element.hidden ? parseFloat(style.marginBottom) || 0 : 0;
    const available = (previewBox.top - rootBox.top + mediaHeight) / seekScale - margin;
    const width = Math.max(0, Math.floor(available * ratio * 64) / 64);
    const maxWidth = `${width}px`;
    if (element.style.maxWidth !== maxWidth) element.style.maxWidth = maxWidth;
    const horizontalBorder = (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
    const verticalBorder = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
    const hidden = width <= horizontalBorder || available <= verticalBorder;
    if (element.hidden !== hidden) element.hidden = hidden;
  }

  function hidePreviewMedia(element = previewMedia?.element) {
    if (element) element.hidden = true;
    if (element && previewMedia?.element !== element) return;
    previewMedia = null;
    const observer = previewResize;
    previewResize = null;
    observer?.disconnect();
    if (previewResizeFrame !== null) window.cancelAnimationFrame(previewResizeFrame);
    previewResizeFrame = null;
  }

  function showPreviewMedia(element, ratio) {
    if (previewMedia?.element !== element) hidePreviewMedia();
    previewMedia = {element, ratio};
    positionPreview();
    fitPreviewMedia();
    if (!previewResize && typeof window.ResizeObserver === 'function') {
      const observer = new window.ResizeObserver(() => {
        if (!active || previewResize !== observer || requestedPreview === null || previewResizeFrame !== null) return;
        // Observe the preview too: viewport-dependent width can rewrap the
        // caption without resizing its player. Fit outside observer delivery
        // because changing the media height also changes the preview's size.
        previewResizeFrame = window.requestAnimationFrame(() => {
          if (previewResize !== observer) return;
          previewResizeFrame = null;
          positionPreview();
          fitPreviewMedia();
        });
      });
      previewResize = observer;
      observer.observe(root);
      observer.observe(seek);
      observer.observe(preview);
    }
  }

  function ensurePreviewVideo() {
    if (previewVideo) return previewVideo;
    // Do not allocate an auxiliary native media element for a view that
    // only shows timestamps, chapters or image thumbnails.
    const element = document.createElement('video');
    element.defaultMuted = true;
    element.muted = true;
    element.playsInline = true;
    element.preload = 'none';
    element.dataset.vp = 'preview-video';
    element.hidden = true;
    listen(element, 'loadedmetadata', updatePreviewFrame);
    listen(element, 'loadeddata', updatePreviewFrame);
    listen(element, 'seeked', updatePreviewFrame);
    listen(element, 'error', () => hidePreviewMedia(element));
    preview.insertBefore(element, previewTime);
    previewVideo = element;
    return element;
  }

  function hidePreview() {
    requestedPreview = null;
    preview.hidden = true;
    hidePreviewMedia();
    if (previewVideo) previewVideo.hidden = true;
    previewImage.hidden = true;
    activeThumbnail = null;
    window.clearTimeout(previewTimer);
  }

  function updatePreviewFrame() {
    if (!active || requestedPreview === null || !previewSource || !previewVideo || previewVideo.readyState < 1) return;
    const end = Number.isFinite(previewVideo.duration) ? Math.max(0, previewVideo.duration - .04) : requestedPreview;
    const time = Math.min(requestedPreview, end);
    if (previewVideo.seeking) return;
    if (Math.abs(previewVideo.currentTime - time) > .08) {
      hidePreviewMedia(previewVideo);
      previewVideo.currentTime = time;
    } else if (previewVideo.readyState >= 2) {
      showPreviewMedia(previewVideo, 16 / 9);
    } else {
      hidePreviewMedia(previewVideo);
    }
  }

  function renderThumbnail() {
    const item = activeThumbnail;
    if (!active || !item || requestedPreview === null || !previewImg.complete || !previewImg.naturalWidth) {
      hidePreviewMedia(previewImage);
      return;
    }
    const width = previewImg.naturalWidth, height = previewImg.naturalHeight;
    const region = item.region ?? {x:0,y:0,width,height};
    if (region.x + region.width > width || region.y + region.height > height) {
      hidePreviewMedia(previewImage);
      return;
    }
    previewImage.style.aspectRatio = region.width + ' / ' + region.height;
    previewImg.style.width = width / region.width * 100 + '%';
    previewImg.style.height = height / region.height * 100 + '%';
    previewImg.style.left = -region.x / region.width * 100 + '%';
    previewImg.style.top = -region.y / region.height * 100 + '%';
    showPreviewMedia(previewImage, region.width / region.height);
  }

  function renderPreviewChapter(time) {
    const chapter = chapters.at(time);
    previewChapter.hidden = !chapter;
    setText(previewChapter, chapter?.title ?? '');
  }

  function showPreview(event) {
    if (!bounds || event.pointerType === 'touch') return;
    const box = seek.getBoundingClientRect();
    if (!box.width) return;
    const fraction = clamp((event.clientX - box.left) / box.width, 0, 1);
    const time = bounds.start + fraction * (bounds.end - bounds.start);
    requestedPreview = time;
    previewFraction = fraction;
    preview.hidden = false;
    previewTime.textContent = formatTime(time);
    renderPreviewChapter(time);
    preview.style.setProperty('--vp-preview-x', (fraction * 100) + '%');
    positionPreview(box);
    if (thumbnails) {
      if (previewVideo) hidePreviewMedia(previewVideo);
      const item = thumbnails.at(time);
      if (!item) { activeThumbnail = null; hidePreviewMedia(previewImage); return; }
      activeThumbnail = item;
      if (previewImg.getAttribute('src') !== item.url) {
        hidePreviewMedia(previewImage);
        previewImg.src = item.url;
      } else renderThumbnail();
      return;
    }
    if (!previewSource) return;
    ensurePreviewVideo();
    if (loadedPreviewSource !== previewSource) {
      loadedPreviewSource = previewSource;
      previewVideo.preload = 'auto';
      previewVideo.src = previewSource;
    }
    hidePreviewMedia(previewVideo);
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(updatePreviewFrame, 100);
  }

  function observedChapterValue() {
    const activeChapter=chapters.at(state?.currentTime??NaN);
    return availableChapters.includes(activeChapter)?String(activeChapter.start):'';
  }

  function updateChapters(c=player.capabilities) {
    if(!c.seek)chapterRequest=null;
    if(indexedChapters!==chapters || indexedStart!==bounds?.start || indexedEnd!==bounds?.end || indexedSeek!==c.seek) {
      indexedChapters=chapters;indexedStart=bounds?.start;indexedEnd=bounds?.end;indexedSeek=c.seek;
      availableChapters=bounds&&c.seek?chapters.items.filter(item=>item.start>=bounds.start&&item.start<bounds.end):[];
      chapterOptions=[['','Choose chapter'],...availableChapters.map(item=>[String(item.start),formatTime(item.start)+' · '+item.title])];
      lastMenuChapter=null;
      markers.replaceChildren();
      for(const chapter of availableChapters){
        if(chapter.start===bounds.start)continue;
        const marker=document.createElement('span');
        marker.style.left=((chapter.start-bounds.start)/(bounds.end-bounds.start)*100)+'%';
        markers.append(marker);
      }
      find('chapters-row').hidden=!availableChapters.length;
      if(!availableChapters.length)setSelect(chapterSelect,[],null);
    }
    const hideSettings=!(availableChapters.length||c.playbackRate||(c.audioTracks&&c.audioTrackSelection)||(c.qualities&&c.qualitySelection)||(c.textTracks&&c.textTrackSelection)||c.pictureInPicture);
    if(settings.hidden!==hideSettings)settings.hidden=hideSettings;
    if(hideSettings&&!menu.hidden)closeMenu();
    // Keep an uncommitted focused selection when the choices have not changed.
    // Replacing the chapter index must still replace obsolete options.
    if(!menu.hidden&&availableChapters.length&&(focusedElement()!==chapterSelect||
      lastMenuChapter===null&&!selectOptionsMatch(chapterSelect,chapterOptions))){
      const selected=observedChapterValue();
      if(lastMenuChapter!==selected){
        lastMenuChapter=selected;
        setSelect(chapterSelect,chapterOptions,selected);
      }
    }
  }

  function updateBuffered(ranges) {
    const signature = bounds ? JSON.stringify([bounds.start, bounds.end, ranges]) : '';
    if (bufferSignature === signature) return;
    bufferSignature = signature;
    buffered.replaceChildren();
    if (!bounds) return;
    const span = bounds.end - bounds.start;
    for (const [start, end] of ranges) {
      const a = clamp((start - bounds.start) / span, 0, 1);
      const b = clamp((end - bounds.start) / span, 0, 1);
      if (b <= a) continue;
      const segment = document.createElement('span');
      segment.style.left = a * 100 + '%';
      segment.style.width = (b - a) * 100 + '%';
      buffered.append(segment);
    }
  }

  function renderTime(time) {
    setText(current,formatTime(time));
    if (!bounds || !Number.isFinite(time)) {
      setAttribute(seek,'aria-valuetext','Unknown');
      played.style.width = '0%';
      return;
    }
    const position = clamp((time - bounds.start) / (bounds.end - bounds.start), 0, 1);
    played.style.width = position * 100 + '%';
    setAttribute(seek,'aria-valuetext',formatTime(time));
  }

  function render(nextState, nextTimeline, nextDisplay) {
    const changedPlayback = state?.paused !== nextState.paused || state?.ended !== nextState.ended;
    state = nextState;
    const c = player.capabilities;
    if(!c.timeline)nextTimeline=null;
    display = c.displayState?nextDisplay:null;
    loading.hidden = !status.hidden || !(state.loading === true || state.buffering === true);
    const seekable = nextTimeline?.seekable ?? [];
    const live = state.live === true;
    const latest = seekable.at(-1);
    const finite = Number.isFinite(state.duration) && state.duration > 0;
    bounds = live ? (latest && Number.isFinite(latest[0]) && Number.isFinite(latest[1]) && latest[0]>=0 && latest[1]>latest[0] ? {start:latest[0],end:latest[1]} : null) : finite ? {start:0,end:state.duration} : null;
    seek.disabled = !c.seek || !bounds;
    if (bounds && !scrubbing) {
      seek.min = String(bounds.start);
      seek.max = String(bounds.end);
      seek.value = String(clamp(state.currentTime ?? bounds.start, bounds.start, bounds.end));
    }
    if (!scrubbing) renderTime(state.currentTime ?? NaN);
    setText(duration,live?'LIVE':formatTime(state.duration));
    const liveAction=live&&c.goLive;
    goLive.hidden=!liveAction;
    goLive.disabled=!bounds;
    duration.hidden=liveAction;
    updateBuffered(nextTimeline?.buffered ?? []);
    syncControls(c);
    updateChapters(c);
    const playing = state.paused === false && !state.ended;
    play.disabled = state.paused === null;
    setLabel(play, playing ? 'pause' : 'play', playing ? 'Pause' : 'Play');
    setLabel(mute, state.muted || state.volume === 0 ? 'mute' : 'volume', state.muted ? 'Unmute' : 'Mute');
    mute.disabled=!c.mute||state.muted===null;
    volume.disabled=!c.volume||state.volume===null;
    if (volumePointers.size && !volume.disabled) {
      volumeNeedsReconcile = Number(volume.value) !== (state.volume ?? 1);
    } else {
      volume.value = String(state.volume ?? 1);
      volumeNeedsReconcile = false;
    }
    volume.style.setProperty('--vp-volume-fill', Number(volume.value) * 100 + '%');
    setAttribute(volume,'aria-valuetext',state.volume===null?'Unknown':Math.round(Number(volume.value)*100)+'%');
    setLabel(fullscreen, display?.fullscreen ? 'minimize' : 'fullscreen', display?.fullscreen ? 'Exit fullscreen' : 'Fullscreen');
    setText(pip,display?.pictureInPicture?'Exit picture in picture':'Picture in picture');
    if(rateSettlement?.observed){
      const settled=rateSettlement;rateSettlement=null;
      if(!menu.hidden)populateMenu(false,settled);
    }else if (!rateSettlement&&!menu.hidden && state.playbackRate !== null && focusedElement() !== rate&&!pendingSettings.has(rate)) rate.value = String(state.playbackRate);
    if (changedPlayback) showControls();
  }

  function invalidateMedia() {
    if(!active)return;
    mediaEpoch++;
    chapterRequest=null;
    // Detach the previous read; an SDK promise can remain pending indefinitely.
    pendingReads.clear();dirtyReads.clear();renderTicket=null;
    latestState=null;latestTimeline=null;latestDisplay=null;
    observedRevision=player.sourceRevision;
    state=null;display=null;bounds=null;scrubbing=false;volumeNeedsReconcile=false;
    syncDisplayControls(player.capabilities);
    resetGesture();hidePreview();
    if(!menu.hidden)closeMenu();
    pendingSettings.clear();settingReads.clear();rateSettlement=null;
    for(const select of [rate,quality,audio,captions]){
      select.replaceChildren();select.disabled=true;select.removeAttribute('aria-busy');select.removeAttribute('aria-disabled');
    }
    clearStatus(true);
    seek.disabled=true;
    play.disabled=true;
    renderTime(NaN);
    setText(duration,'–:––');
    duration.hidden=false;goLive.hidden=true;goLive.disabled=true;
    updateBuffered([]);
    updateChapters();
    showControls();
  }

  function detachErrors() {
    const previous=errorSubscription;
    errorSubscription=null;
    previous?.remove?.();
  }

  function syncErrors(c,initial=false) {
    if(errorSupport===c.errors)return;
    errorSupport=c.errors;
    try{detachErrors()}catch(error){report(error)}
    if(!active||!c.errors)return;
    const token={remove:null};
    errorSubscription=token;
    try{
      const remove=player.subscribeErrors(error=>{
        if(active&&errorSubscription===token&&player.capabilities.errors&&error.fatal!==false)
          report(error.message,error.fatal===true);
      });
      // Registration may synchronously invalidate the view or its binding.
      if(!active||errorSubscription!==token){remove();return}
      token.remove=remove;
    }catch(error){
      if(errorSubscription===token)errorSubscription=null;
      if(initial)throw error;
      // Do not repeatedly attempt a failed registration on every frame.
      // Keep native error observation until a new capability transition.
      report(error);
    }
  }

  function syncOptionalReaders(c) {
    for(const [key,capability,read] of optionalReaders){
      if(c[capability]){
        if(!readers.has(key)){readers.set(key,read);dirtyReads.add(key)}
      }else if(readers.delete(key)){
        // A dropped capability invalidates its in-flight query even when
        // the underlying logical source has not changed.
        pendingReads.delete(key);dirtyReads.delete(key);
        if(key==='timeline')latestTimeline=null;
        else latestDisplay=null;
        publishObservation();
      }
    }
  }

  function scheduleRead() {
    if(!active||refreshFrame!==null||(!capabilitiesDirty&&![...dirtyReads].some(key=>!pendingReads.has(key))))return;
    refreshFrame=window.requestAnimationFrame(()=>{
      refreshFrame=null;
      refresh();
    });
  }

  function requestRefresh() {
    if(!active)return;
    if(observedRevision!==player.sourceRevision)invalidateMedia();
    // Capability discovery is also coalesced by animation frame. A state
    // read stalled in an SDK must not prevent a new auxiliary capability
    // from becoming observable.
    capabilitiesDirty=true;
    for(const key of readers.keys())dirtyReads.add(key);
    scheduleRead();
  }

  function publishObservation() {
    if(!active||!latestState||renderTicket)return;
    const token={};
    renderTicket=token;
    window.queueMicrotask(()=>{
      if(renderTicket!==token||!active)return;
      renderTicket=null;
      if(observedRevision!==player.sourceRevision){requestRefresh();return}
      if(latestState)render(latestState,latestTimeline,latestDisplay);
    });
  }

  function refresh() {
    if(!active)return;
    if(observedRevision!==player.sourceRevision){
      invalidateMedia();
      for(const key of readers.keys())dirtyReads.add(key);
    }
    capabilitiesDirty=false;
    const c=player.capabilities;
    syncOptionalReaders(c);
    syncControls(c);
    syncErrors(c);
    if(!active)return;
    const revision=player.sourceRevision,epoch=mediaEpoch;
    for(const [key,read] of readers){
      if(!dirtyReads.has(key)||pendingReads.has(key))continue;
      dirtyReads.delete(key);
      const token={};
      const settledRate=key==='state'?rateSettlement:null;
      pendingReads.set(key,token);
      const current=()=>active&&pendingReads.get(key)===token&&revision===player.sourceRevision&&epoch===mediaEpoch;
      void (async()=>{
        try{
          const value=await read();
          if(!current())return;
          if(key==='state'){
            latestState=value;
            if(settledRate&&rateSettlement===settledRate)settledRate.observed=true;
          }
          else if(key==='timeline')latestTimeline=value;
          else latestDisplay=value;
          publishObservation();
        }catch(error){
          if(!current())return;
          // A failed state observation reports the error but cannot confirm
          // a rate settlement. The next valid state read still owns it.
          if(key==='state')report(error);
          else {
            // Auxiliary failures are isolated. Do not retain obsolete ranges
            // or invent a display state after a rejected observation.
            if(key==='timeline')latestTimeline=null;
            else latestDisplay=null;
            publishObservation();
          }
        }finally{
          if(pendingReads.get(key)===token){
            pendingReads.delete(key);
            if(observedRevision!==player.sourceRevision)requestRefresh();
            else scheduleRead();
          }
        }
      })();
    }
  }

  function setMetadata({ title = '', subtitle = '', previewSource: source = null, thumbnails: thumbnailIndex = null, chapters: chapterEntries } = {}) {
    if (!active) throw new Error('Video view has been destroyed');
    if (thumbnailIndex !== null && typeof thumbnailIndex?.at !== 'function') throw new TypeError('Invalid thumbnail index');
    const nextChapters = createVideoChapters(chapterEntries);
    chapterRequest=null;
    if (thumbnails !== thumbnailIndex) {
      hidePreview();
      thumbnails = thumbnailIndex;
      previewImg.removeAttribute('src');
    }
    if (thumbnails) source = null;
    const automatic = autoChapters && chapterEntries === undefined;
    if (!automatic && stopChapters) { stopChapters(); stopChapters = null; }
    if (!automatic || !stopChapters) chapters = nextChapters;
    indexedChapters = null;
    find('title').textContent = title;
    find('subtitle').textContent = subtitle;
    if (source !== previewSource) {
      hidePreview();
      previewSource = source;
      // Metadata alone must not start a resource-selection cycle for an
      // unused preview. Reset only a video source we actually assigned.
      if (previewVideo && (loadedPreviewSource !== null || previewVideo.hasAttribute('src'))) {
        previewVideo.removeAttribute('src');
        previewVideo.load();
        // Keep ownership if reset throws so destruction can still release it.
        loadedPreviewSource = null;
      }
    }
    if (automatic && !stopChapters) {
      stopChapters = observeNativeChapters(video, index => {
        if (!active) return;
        chapterRequest=null;
        chapters = index;
        indexedChapters = null;
        hidePreview();
        updateChapters();
      }, {language:chapterLanguage});
    }
    updateChapters();
    // Metadata can replace the chapter index without changing the preview
    // resource or moving the pointer. Keep the current hover caption owned
    // by the new index; the decoded frame or image itself is still current.
    if(requestedPreview!==null&&!preview.hidden){
      renderPreviewChapter(requestedPreview);
      positionPreview();
      fitPreviewMedia();
    }
  }

  function resetGesture() {
    touchStart = null;
    lastTap = null;
    lastTouchEnd = -Infinity;
    window.clearTimeout(gestureTimer);
    gesture.hidden = true;
  }

  function touchDown(event) {
    if (event.pointerType !== 'touch') {
      // A genuine mouse click after touch should not be swallowed.
      lastTouchEnd = -Infinity;
      return;
    }
    if (!event.isPrimary) {
      touchStart = null;
      lastTap = null;
      return;
    }
    touchStart = {id:event.pointerId,x:event.clientX,y:event.clientY,time:window.performance.now()};
  }

  function movedBeyondTap(start,event) {
    return Math.hypot(start.x-event.clientX,start.y-event.clientY)>18;
  }

  function touchMove(event) {
    if(event.pointerType==='touch'&&touchStart?.id===event.pointerId&&movedBeyondTap(touchStart,event)){
      // A returning drag is still a drag. Retire both the current touch and
      // the previous tap even when the host prevents native pan cancellation.
      touchStart=null;
      lastTap=null;
    }
  }

  function touchUp(event) {
    if (event.pointerType !== 'touch') return;
    const start=touchStart;
    touchStart=null;
    const now=window.performance.now();
    lastTouchEnd=now;
    if (!start || start.id!==event.pointerId || now-start.time>400 ||
        movedBeyondTap(start,event)) {
      lastTap=null;
      return;
    }
    showControls();
    // Single tap reveals controls; it never pauses or resumes on a touch device.
    if (!doubleTapSeek || !player.capabilities.seek || !bounds) {lastTap=null;return;}
    const box=video.getBoundingClientRect();
    const fraction=(event.clientX-box.left)/box.width;
    const side=fraction<.4?-1:fraction>.6?1:0;
    if (!side) {lastTap=null;return;}
    if (!lastTap || lastTap.side!==side || now-lastTap.time>330 ||
        Math.hypot(lastTap.x-event.clientX,lastTap.y-event.clientY)>64) {
      lastTap={side,time:now,x:event.clientX,y:event.clientY};
      return;
    }
    lastTap=null;
    const position=Number.isFinite(video.currentTime)?video.currentTime:state?.currentTime;
    if (!Number.isFinite(position))return;
    const target=clamp(position+side*doubleTapSeek,bounds.start,bounds.end);
    const delta=target-position;
    if (!delta)return;
    const revision=player.sourceRevision;
    // Keep the visual cue tied to this source; a later load clears it.
    gesture.dataset.side=side<0?'left':'right';
    gesture.textContent=(delta>0?'+':'−')+Number(Math.abs(delta).toFixed(1))+' s';
    gesture.hidden=false;
    window.clearTimeout(gestureTimer);
    gestureTimer=window.setTimeout(()=>{if(active&&player.sourceRevision===revision)gesture.hidden=true},650);
    run(()=>player.seek(target));
  }

  function togglePlayback() {
    if (!state || state.paused === null) return;
    if (state.paused === false && !state.ended) return player.pause();
    return onPlay ? onPlay() : player.play();
  }

  function toggleFullscreen() {
    if(!canToggleFullscreen(player.capabilities))return;
    return display?.fullscreen ? player.exitFullscreen() : player.requestFullscreen();
  }

  function destroy() {
    if (!active) return;
    active = false;
    chapterRequest=null;
    const failures = [];
    const cleanup=fn=>{try{fn()}catch(error){failures.push(error)}};
    try {
      cleanup(unsubscribe);
      cleanup(detachErrors);
      cleanup(()=>stopChapters?.());
      stopChapters = null;
      cleanup(()=>events.abort());
      cleanup(()=>menuEvents?.abort());menuEvents=null;
      cleanup(stopMenuRefresh);pendingSettings.clear();settingReads.clear();rateSettlement=null;
      cleanup(clearHide);
      cleanup(cancelFocusReview);
      if(refreshFrame!==null)cleanup(()=>window.cancelAnimationFrame(refreshFrame));
      refreshFrame=null;pendingReads.clear();dirtyReads.clear();renderTicket=null;capabilitiesDirty=false;
      cleanup(resetGesture);
      cleanup(hidePreview);
      cleanup(()=>previewImg.removeAttribute('src'));
      if (previewVideo && (loadedPreviewSource !== null || previewVideo.hasAttribute('src'))) {
        cleanup(()=>previewVideo.removeAttribute('src'));
        cleanup(()=>previewVideo.load());
      }
      cleanup(()=>layer.remove());
      cleanup(()=>{video.controls = originalControls});
      if (!originalClass) cleanup(()=>root.classList.remove('vp-player'));
      cleanup(()=>{
        if (originalTabindex === null) root.removeAttribute('tabindex');
        else root.setAttribute('tabindex', originalTabindex);
      });
      for(const [name,value] of addedAttributes)cleanup(()=>{
        if(root.getAttribute(name)===value)root.removeAttribute(name);
      });
    } finally {
      // Keep the reservation until every restoration step has been attempted.
      // An unsubscribe or a DOM callback cannot mount another view under
      // the old cleanup and have its newly installed attributes removed.
      mounted.delete(root);
    }
    if (failures.length) throw new AggregateError(failures, 'Video view cleanup failed');
  }

  // Include partially installed event handlers in initialization rollback.
  mounted.add(root);
  try {
    const c = player.capabilities;
    setIcon(back, 'back', 'Back');
    setIcon(previous, 'previous', 'Previous video');
    setIcon(next, 'next', 'Next video');
    setIcon(play, 'play', 'Play');
    setIcon(mute, 'volume', 'Mute');
    setIcon(fullscreen, 'fullscreen', 'Fullscreen');
    setIcon(settings, 'more', 'Settings');
    menu.id=menuId(document);
    settings.setAttribute('aria-controls',menu.id);
    back.hidden = typeof onBack !== 'function';
    previous.hidden = typeof onPrevious !== 'function';
    next.hidden = typeof onNext !== 'function';
    syncControls(c);

    listen(back, 'click', () => run(onBack,{navigation:true}));
    listen(previous, 'click', () => run(onPrevious,{navigation:true}));
    listen(next, 'click', () => run(onNext,{navigation:true}));
    listen(play, 'click', () => run(togglePlayback));
    listen(video, 'pointerdown', touchDown);
    listen(video, 'pointermove', touchMove);
    listen(video, 'pointerup', touchUp);
    listen(video, 'pointercancel', event => { if(event.pointerType==='touch'){touchStart=null;lastTap=null;} });
    listen(video, 'click', event => {
      showControls();
      // PointerEvent on modern browsers, recent pointerup for legacy MouseEvent.
      if(event.pointerType==='touch'||(!event.pointerType&&window.performance.now()-lastTouchEnd<650))return;
      run(togglePlayback);
    });
    listen(mute, 'click', () => {if(player.capabilities.mute&&state?.muted!=null)run(() => player.setMuted(!state.muted),{preference:'muted'});});
    listen(volume, 'input', () => {
      volume.style.setProperty('--vp-volume-fill', Number(volume.value) * 100 + '%');
      setAttribute(volume,'aria-valuetext',Math.round(Number(volume.value)*100)+'%');
      if(player.capabilities.volume&&state?.volume!=null)run(() => player.setVolume(Number(volume.value)),{preference:'volume'});
    });
    // WebKit can drop :active on a range while the pointer is still held.
    // Each pointer type can have a primary contact. Keep the draft until
    // all presses that started on the slider end, including outside it.
    listen(volume,'pointerdown',event=>{
      if(event.isPrimary&&event.button===0&&!volume.disabled)volumePointers.add(event.pointerId);
    });
    function releaseVolumePointer(event) {
      if(event.type==='blur')volumePointers.clear();
      else if(!volumePointers.delete(event.pointerId)||volumePointers.size)return;
      if(!volumeNeedsReconcile)return;
      // A current observation received during a native range press leaves
      // the draft alone. Release must reconcile even without a change event
      // (for example, when the media volume changed externally).
      volumeNeedsReconcile=false;
      requestRefresh();
    }
    for(const type of ['pointerup','pointercancel'])window.addEventListener(type,releaseVolumePointer,{capture:true,signal:events.signal});
    listen(window,'blur',releaseVolumePointer);
    listen(fullscreen, 'click', () => {if(canToggleFullscreen(player.capabilities))run(toggleFullscreen)});
    listen(settings, 'click', () => {
      if (!menu.hidden) closeMenu();
      else if(!settings.hidden)openMenu();
    });
    listen(chapterSelect, 'change', () => {
      const value=chapterSelect.value;
      chapterRequest=null;
      if (value !== '' && bounds && player.capabilities.seek) {
        const target=Number(value);
        if (target >= bounds.start && target < bounds.end && availableChapters.some(item=>item.start===target)) {
          const request={}, epoch=mediaEpoch, revision=player.sourceRevision;
          chapterRequest=request;
          run(async()=>{
            try { await player.seek(target); }
            catch(error) {
              // Restore only the failed, still-owned choice. Leaving a
              // rejected destination selected prevents a native retry.
              if(active&&chapterRequest===request&&epoch===mediaEpoch&&revision===player.sourceRevision&&
                !menu.hidden&&chapterSelect.value===value&&availableChapters.length) {
                lastMenuChapter=observedChapterValue();
                setSelect(chapterSelect,chapterOptions,lastMenuChapter);
              }
              throw error;
            } finally {
              if(chapterRequest===request)chapterRequest=null;
            }
          });
        }
      }
    });
    listen(rate,'change',()=>updateSetting(rate,value=>player.setPlaybackRate(Number(value)),'playbackRate'));
    listen(quality,'change',()=>updateSetting(quality,value=>player.setQuality(value),'quality'));
    listen(audio,'change',()=>updateSetting(audio,value=>player.setAudioTrack(value),'audio'));
    listen(captions,'change',()=>updateSetting(captions,value=>player.setTextTrack(value || null),'text'));
    listen(pip, 'click', () => {if(canTogglePiP(player.capabilities))run(() => display?.pictureInPicture ? player.exitPictureInPicture() : player.requestPictureInPicture())});
    listen(goLive,'click',()=>{if(player.capabilities.goLive&&state?.live===true&&bounds)run(()=>player.goLive())});
    // Native range dragging may survive disabling and re-enabling the input
    // during a source change, especially with touch. Keep its original media
    // epoch even after pointerup: the native change can follow lost capture.
    listen(seek,'pointerdown',event=>{
      if(event.isPrimary&&event.button===0&&!seek.disabled){
        seekPointer={id:event.pointerId,epoch:mediaEpoch};seekDraftEpoch=mediaEpoch;
      }
    });
    const releaseSeekPointer=event=>{if(seekPointer?.id===event.pointerId)seekPointer=null};
    for(const type of ['pointerup','pointercancel'])window.addEventListener(type,releaseSeekPointer,{capture:true,signal:events.signal});
    listen(seek,'keydown',()=>{if(!seekPointer)seekDraftEpoch=mediaEpoch});
    listen(seek, 'input', () => {
      seekDraftEpoch=seekPointer?.epoch??seekDraftEpoch??mediaEpoch;
      if(seekDraftEpoch!==mediaEpoch){scrubbing=false;requestRefresh();return}
      scrubbing = true; renderTime(Number(seek.value)); showControls();
    });
    listen(seek, 'change', () => {
      const epoch=seekPointer?.epoch??seekDraftEpoch;
      seekDraftEpoch=seekPointer?.epoch??null;
      scrubbing = false;
      if(epoch!==null&&epoch!==mediaEpoch)requestRefresh();
      else if (bounds && player.capabilities.seek) run(() => player.seek(clamp(Number(seek.value),bounds.start,bounds.end)));
      showControls();
    });
    function cancelScrub() { if (scrubbing) { scrubbing = false; requestRefresh(); } }
    listen(seek, 'pointercancel', cancelScrub);
    listen(seek, 'blur', cancelScrub);
    listen(timeline, 'pointermove', showPreview);
    listen(timeline, 'pointerleave', hidePreview);
    listen(previewImg, 'load', renderThumbnail);
    listen(previewImg, 'error', () => hidePreviewMedia(previewImage));
    listen(video, 'error', () => {
      if(!errorSubscription||!player.capabilities.errors)
        report(new Error(video.error?.message || 'Video could not be loaded'),true);
    });
    listen(video,'playing',()=>{if(fatalPlaybackError)clearStatus(true);requestRefresh()});
    listen(video,'loadstart',()=>{invalidateMedia();requestRefresh()});
    listen(video,'emptied',()=>{invalidateMedia();requestRefresh()});
    listen(root, 'pointermove', showControls);
    listen(root, 'focusin', showControls);
    listen(root,'focusout',reviewFocusAfterTransition);
    const bottom = layer.querySelector('.vp-bottom');
    listen(bottom, 'pointerenter', () => { hovering = true; showControls(); });
    listen(bottom, 'pointerleave', () => { hovering = false; showControls(); });
    listen(root, 'keydown', event => {
      // The final IME key can still carry 229 after isComposing clears.
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && !menu.hidden) { event.preventDefault(); closeMenu(true); return; }
      // A root that is itself an open shadow host retargets a consumer
      // control's keydown to the root. The exposed path still identifies
      // the original focused surface, unlike a closed root's hidden path.
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target!==root || event.composedPath()[0]!==root) return;
      const c=player.capabilities;
      let action,preference;
      switch (event.key.toLowerCase()) {
        case ' ': case 'k': action = togglePlayback; break;
        case 'm': if (c.mute&&state?.muted!=null) {action = () => player.setMuted(!state.muted);preference='muted'} break;
        case 'f': if (canToggleFullscreen(c)) action = toggleFullscreen; break;
        case 'arrowleft': case 'arrowright':
          if (bounds && c.seek) action = () => player.seek(clamp((state?.currentTime ?? bounds.start) + (event.key === 'ArrowLeft' ? -5 : 5), bounds.start, bounds.end));
          break;
      }
      if (action) { event.preventDefault(); showControls(); run(action,{preference}); }
    });

    root.classList.add('vp-player');
    if (originalTabindex === null) root.tabIndex = 0;
    defaultAttribute('role','group');
    if(!root.hasAttribute('aria-labelledby'))defaultAttribute('aria-label',accessibleLabel);
    defaultAttribute('aria-keyshortcuts',['Space','K',...(c.mute?['M']:[]),...(canToggleFullscreen(c)?['F']:[]),...(c.seek?['ArrowLeft','ArrowRight']:[])].join(' '));
    root.append(layer);
    video.controls = false;
    setMetadata(options);
    unsubscribe = player.subscribe(requestRefresh);
    syncErrors(player.capabilities,true);
    if (video.error) report(video.error.message || 'Video could not be loaded',true);
    for(const key of readers.keys())dirtyReads.add(key);
    refresh();
  } catch (error) {
    try { destroy(); } catch (cleanup) { throw new AggregateError([error, cleanup], 'Video view initialization failed'); }
    throw error;
  }

  return Object.freeze({ setMetadata, destroy, slots: Object.freeze({ leading: find('leading'), trailing: find('trailing') }) });
}
