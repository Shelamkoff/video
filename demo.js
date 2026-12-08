import { createVideoPlayer } from './src/index.js';
import { createNativeProvider } from './src/native.js';
import { mountVideoView } from './src/view.js';

const root = document.querySelector('#player');
const video = document.querySelector('#media');
const library = document.querySelector('#library');
const list = document.querySelector('#library-items');
const films = [
  { title: 'Sintel', subtitle: 'Official trailer · Blender Foundation', source: 'https://media.w3.org/2010/05/sintel/trailer.mp4', poster: 'https://media.w3.org/2010/05/sintel/poster.png' },
  { title: 'Big Buck Bunny', subtitle: 'Official trailer · Blender Foundation', source: 'https://media.w3.org/2010/05/bunny/trailer.mp4', poster: 'https://media.w3.org/2010/05/bunny/poster.png' }
];

let current = 0;
const player = createVideoPlayer(createNativeProvider(video, { fullscreenTarget: root }));
const view = mountVideoView(root, player, {
  video,
  ...metadata(films[current]),
  onBack: () => { if (!library.open) library.showModal(); },
  onPrevious: () => select((current + films.length - 1) % films.length),
  onNext: () => select((current + 1) % films.length)
});

function metadata(film) {
  return { title: film.title, subtitle: film.subtitle, previewSource: film.source };
}

function select(index) {
  if (index === current) return;
  const wasPlaying = !video.paused && !video.ended;
  current = index;
  const film = films[current];
  video.poster = film.poster;
  video.src = film.source;
  video.setAttribute('aria-label', film.title + ' trailer');
  view.setMetadata(metadata(film));
  for (const [i, button] of Array.from(list.children).entries()) button.setAttribute('aria-current', i === current ? 'true' : 'false');
  if (wasPlaying) return player.play();
}

for (const [index, film] of films.entries()) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'film';
  button.textContent = film.title;
  button.setAttribute('aria-current', index === current ? 'true' : 'false');
  button.addEventListener('click', () => {
    library.close();
    try { Promise.resolve(select(index)).catch(console.error); }
    catch (error) { console.error(error); }
  });
  list.append(button);
}

// The demo uses a plugin for Media Session, with no application-global handlers
// when the page is restored from bfcache or the plugin is removed.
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
      const update = () => {
        const film = films[current];
        if (session.metadata?.title !== film.title) session.metadata = new MediaMetadata({ title: film.title, artist: 'Blender Foundation' });
      };
      update();
      onCleanup(() => { session.metadata = null; });
      onCleanup(player.subscribe(update));
      install('play', () => { void player.play().catch(console.error); });
      install('pause', () => { void player.pause().catch(console.error); });
      install('previoustrack', () => { void Promise.resolve(select((current + films.length - 1) % films.length)).catch(console.error); });
      install('nexttrack', () => { void Promise.resolve(select((current + 1) % films.length)).catch(console.error); });
    }
  });
}

window.addEventListener('pagehide', event => {
  if (event.persisted) return;
  try { view.destroy(); } finally { player.destroy(); }
});
