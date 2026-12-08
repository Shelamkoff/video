import { createVideoPlayer } from './src/index.js';
import { createNativeProvider } from './src/native.js';
import { mountVideoView } from './src/view.js';
import { createVideoPlaylist } from './src/playlist.js';
import { createAutoAdvancePlugin } from './src/plugins/auto-advance.js';

const root = document.querySelector('#player');
const video = document.querySelector('#media');
const library = document.querySelector('#library');
const list = document.querySelector('#library-items');
const errorMessage = document.querySelector('#demo-error');
const films = [
  { id: 'sintel', title: 'Sintel', subtitle: 'Official trailer · Blender Foundation', source: 'https://media.w3.org/2010/05/sintel/trailer.mp4', poster: 'https://media.w3.org/2010/05/sintel/poster.png' },
  { id: 'bunny', title: 'Big Buck Bunny', subtitle: 'Official trailer · Blender Foundation', source: 'https://media.w3.org/2010/05/bunny/trailer.mp4', poster: 'https://media.w3.org/2010/05/bunny/poster.png' }
];

const player = createVideoPlayer(createNativeProvider(video, { fullscreenTarget: root }));
const playlist = createVideoPlaylist(player, films.map(film => ({
  id: film.id, title: film.title, source: { kind: 'native', src: film.source }
})), { initialIndex: 0, repeat: true });
const view = mountVideoView(root, player, {
  video,
  ...metadata(films[0]),
  onBack: () => { if (!library.open) library.showModal(); },
  onPrevious: async () => { await navigate(-1); },
  onNext: async () => { await navigate(1); }
});

function metadata(film) {
  return { title: film.title, subtitle: film.subtitle, previewSource: film.source };
}

function report(error) {
  errorMessage.textContent = error instanceof Error ? error.message : String(error);
  errorMessage.hidden = false;
}

function navigationOptions() {
  errorMessage.hidden = true;
  return { play: !video.paused && !video.ended };
}

function navigate(direction) {
  const options = navigationOptions();
  return direction > 0 ? playlist.next(options) : playlist.previous(options);
}

function select(index) {
  return playlist.select(index, navigationOptions());
}

let renderedIndex = 0;
const unsubscribeSelection = playlist.subscribe(state => {
  root.setAttribute('aria-busy', String(state.pendingIndex !== null));
  if (state.pendingIndex !== null || state.currentIndex === renderedIndex) return;
  renderedIndex = state.currentIndex;
  if (renderedIndex === null) {
    view.setMetadata({ title: 'No video selected', subtitle: 'Choose a video to continue' });
  } else {
    const film = films[renderedIndex];
    video.poster = film.poster;
    video.setAttribute('aria-label', film.title + ' trailer');
    view.setMetadata(metadata(film));
    errorMessage.hidden = true;
  }
  for (const [i, button] of Array.from(list.children).entries()) {
    button.setAttribute('aria-current', i === renderedIndex ? 'true' : 'false');
  }
});

for (const [index, film] of films.entries()) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'film';
  button.textContent = film.title;
  button.setAttribute('aria-current', index === 0 ? 'true' : 'false');
  button.addEventListener('click', () => {
    library.close();
    void select(index).catch(report);
  });
  list.append(button);
}

const removeAutoAdvance = player.use(createAutoAdvancePlugin(playlist, { onError: report }));

if ('mediaSession' in navigator && typeof MediaMetadata === 'function') {
  player.use({
    id: 'demo.media-session',
    setup({ player, onCleanup }) {
      const session = navigator.mediaSession;
      const install = (name, action) => {
        try {
          session.setActionHandler(name, action);
          onCleanup(() => session.setActionHandler(name, null));
        } catch { /* Action may be unavailable on this platform. */ }
      };
      const update = state => {
        const film = state.currentIndex === null ? null : films[state.currentIndex];
        if (!film) { session.metadata = null; return; }
        if (session.metadata?.title !== film.title) session.metadata = new MediaMetadata({ title: film.title, artist: 'Blender Foundation' });
      };
      update(playlist.getState());
      onCleanup(() => { session.metadata = null; });
      onCleanup(playlist.subscribe(update));
      install('play', () => { void player.play().catch(report); });
      install('pause', () => { void player.pause().catch(report); });
      install('previoustrack', () => { void navigate(-1).catch(report); });
      install('nexttrack', () => { void navigate(1).catch(report); });
    }
  });
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  for (const dispose of [removeAutoAdvance, unsubscribeSelection, view.destroy, playlist.destroy, player.destroy]) {
    try { dispose(); } catch (error) { console.error(error); }
  }
});
