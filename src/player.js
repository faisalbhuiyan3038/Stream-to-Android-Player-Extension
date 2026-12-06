import 'vidstack/styles/defaults.css';
import 'vidstack/styles/community-skin/video.css';
import 'vidstack/define/media-player.js';
import 'vidstack/define/media-community-skin.js';
import { isHLSProvider } from 'vidstack';
import Hls from 'hls.js';
import { loadSubtitleAsVtt } from './subtitles.mjs';
import { getVideoUrl, getSubtitleList, getTitle, getPreferredHeight, getInlineId, loadableUrl, inlineMime, manifestMime } from './page-params.mjs';
import { attachPlaybackMemory, lockOrientationOnFullscreen, makeToast, createMemory } from './player-memory.mjs';
import { SegmentPrefetcher, bufferingSettings } from './prefetch.mjs';
import { createPrefetchLoader } from './hls-prefetch.mjs';
import { openPlayerCache } from './stream-cache.mjs';
import { createCacheLoader, createUnwrapLoader, hlsPlan, pickLevelIndex, desiredHeight } from './cache-hls.mjs';
import { createSaveControl, throttle } from './cache-ui.mjs';
import { startFileCache, onComplete, saveCached, attachSaver } from './player-cache.mjs';
import { createAudioFx } from './audio-fx.mjs';
import { createAudioControl, attachAudioKeys } from './audio-ui.mjs';
import { isLocalMode, chooseLocalFile } from './local-file.mjs';

// The extension's settings (player pages are extension pages, so storage is available)
async function readSettings() {
  try {
    const api = globalThis.browser || globalThis.chrome;
    const r = await api.storage.local.get('settings');
    return (r && r.settings) || {};
  } catch {
    return {};
  }
}

const isMobile = () => /Android|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;

let videoUrl = getVideoUrl(window.location);
// A file from this device (?local=1, src/local-file.mjs): { url, title, mime, memoryKey, subtitles }
let local = null;
// Quality picked in the stream list (master opened because that variant has separate audio)
const pageHeight = getPreferredHeight(window.location);
const errorEl = document.getElementById('error-message');
const player = document.querySelector('media-player');
const toast = makeToast(document.getElementById('toast'));
let title = getTitle(window.location);
function showTitle() {
  if (!title) return;
  document.title = title;
  player.setAttribute('title', title);
}
showTitle();

// Subtitle files detected on the source page, passed by the background script as ?subs=[{url,label,lang}]
let subtitles = getSubtitleList(window.location);

// Per-subtitle outcome, read by the browser tests: { label, format, via: 'converted'|'failed' }
window._subtitleStatus = [];

// Every format is converted to WebVTT first (src/subtitles.mjs) and handed over as text,
// so the result does not depend on Vidstack's own parsers or on CORS for the subtitle host.
async function addSubtitles() {
  let first = true;
  for (const sub of subtitles) {
    const status = { label: sub.label || '', format: '', via: 'pending' };
    window._subtitleStatus.push(status);
    try {
      const { vtt, format } = await loadSubtitleAsVtt(sub);
      status.format = format;
      player.textTracks.add({
        content: vtt,
        type: 'vtt',
        kind: 'subtitles',
        label: sub.label || sub.lang || `Subtitles ${window._subtitleStatus.length}`,
        language: sub.lang || 'und',
        default: first
      });
      first = false;
      status.via = 'converted';
    } catch (e) {
      status.via = 'failed';
      console.warn('Could not load subtitle', sub.url, e);
    }
  }
}

// Detect stream type from URL
function getStreamType(url) {
  const lower = url.toLowerCase().split('?')[0];
  if (lower.endsWith('.m3u8') || lower.endsWith('.m3u')) return 'hls';
  if (lower.endsWith('.mpd')) return 'dash';
  return 'native'; // mp4, webm, ts, etc.
}

if (isLocalMode(window.location)) {
  chooseLocalFile().then((file) => {
    local = file;
    videoUrl = file.url;
    title = file.title;
    subtitles = file.subtitles;
    showTitle();
    start();
  });
} else if (!videoUrl) {
  errorEl.textContent = 'No video URL provided.';
  player.style.display = 'none';
} else {
  const streamType = getStreamType(videoUrl);

  if (streamType === 'dash') {
    // Vidstack 0.6.x has no DASH provider (the old dash.js attach never fired
    // and left an empty player), so hand DASH streams to the Shaka page.
    window.location.replace('player-shaka.html' + window.location.search + window.location.hash);
  } else {
    start();
  }
}

async function start() {
  const mobile = isMobile();
  const buffering = bufferingSettings(await readSettings(), { mobile });
  const streamType = getStreamType(videoUrl);
  const memory = createMemory();
  let hlsProvider = null;
  let hls = null;
  let badge = null;
  let filePlan = null;

  // Whole-video download while watching (FastStream-style, src/stream-cache.mjs): every segment
  // of the playing quality goes to IndexedDB, and hls.js is served from there.
  let cache = null;
  if (buffering.wholeVideo && !local) {
    const update = throttle(c => { if (badge) badge.update(c.progress()); }, 500);
    cache = await openPlayerCache({ maxBytes: buffering.cacheBytes, parallel: buffering.parallel, mobile, onChange: update, masterUrl: videoUrl })
      .catch((e) => { console.warn('Whole-video download unavailable:', e); return null; });
  }
  window._cache = cache; // read by the browser tests
  const prefetcher = !cache && buffering.enabled
    ? new SegmentPrefetcher({ maxParallel: buffering.parallel, maxBytes: buffering.prefetchBytes })
    : null;
  window._prefetch = prefetcher; // read by the browser tests

  // hls.js with the cache: play (and download) one quality, the one closest to the screen size or
  // to the quality picked last time; the quality menu changes it, and the download follows.
  function attachCache(instance) {
    hls = instance;
    window._hls = instance;
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      if (instance.levels.length < 2) return;
      const index = pickLevelIndex(instance.levels, desiredHeight(pageHeight || memory.preferredHeight()));
      if (index >= 0) {
        instance.startLevel = index;
        instance.currentLevel = index;
      }
    });
    const replan = () => cache.setPlan(hlsPlan(instance));
    for (const ev of [Hls.Events.LEVEL_LOADED, Hls.Events.LEVEL_SWITCHED, Hls.Events.AUDIO_TRACK_LOADED, Hls.Events.AUDIO_TRACK_SWITCHED]) {
      instance.on(ev, replan);
    }
  }

  // HLS: hand our locally bundled Hls class to the provider so no CDN
  // fetch is attempted (extension CSP blocks external scripts).
  player.addEventListener('provider-change', (event) => {
    const provider = event.detail;
    if (isHLSProvider(provider)) {
      hlsProvider = provider;
      provider.library = Hls;
      const depth = {
        maxBufferLength: buffering.bufferAhead,
        maxMaxBufferLength: buffering.bufferAhead * 2,
        maxBufferSize: buffering.maxBufferBytes,
        backBufferLength: 30
      };
      if (cache) {
        provider.config = { fLoader: createCacheLoader(createUnwrapLoader(Hls.DefaultConfig.loader), () => cache), ...depth };
        provider.onInstance(attachCache);
      } else if (prefetcher) {
        // "Faster buffering": parallel fragment downloads + a deeper buffer
        provider.config = {
          fLoader: createPrefetchLoader(createUnwrapLoader(Hls.DefaultConfig.loader), () => hlsProvider && hlsProvider.instance, prefetcher, { aheadSeconds: buffering.bufferAhead }),
          ...depth
        };
      } else {
        provider.config = { fLoader: createUnwrapLoader(Hls.DefaultConfig.loader) };
      }
      // Without the cache: start at the quality picked in the stream list, if any
      if (!cache && pageHeight) {
        provider.onInstance((instance) => {
          instance.on(Hls.Events.MANIFEST_PARSED, () => {
            if (instance.levels.length < 2) return;
            const index = pickLevelIndex(instance.levels, pageHeight);
            if (index >= 0) {
              instance.startLevel = index;
              instance.currentLevel = index;
            }
          });
        });
      }
    }
  });

  async function saveNow(mode) {
    try {
      const level = hls && hls.levels[hls.currentLevel];
      const audio = hls && hls.audioTracks && hls.audioTracks[hls.audioTrack];
      const name = await saveCached(cache, {
        filePlan, url: videoUrl, title, mode,
        choice: { height: level && level.height, bandwidth: level && level.bitrate, audioLanguage: audio && audio.lang }
      });
      if (name) toast(`Saved ${name}`);
    } catch (e) {
      toast(`Could not save: ${e.message || e}`);
    }
  }

  // an inline manifest (?inline=) or a local file is a blob: URL, so its type is said explicitly
  player.src = local ? { src: videoUrl, type: local.mime }
    : getInlineId(window.location) ? { src: await loadableUrl(window.location, videoUrl), type: manifestMime(videoUrl) } : videoUrl;

  // Tracks are added once the source can play, so a source change during start-up
  // cannot drop them; then autoplay.
  player.addEventListener('can-play', () => {
    // The skin brings double-tap seek and tap-to-pause; resume position, remembered speed and
    // landscape-on-fullscreen are ours (shared with the Shaka page).
    const video = player.querySelector('video');
    if (video) {
      // the rate goes through Vidstack's own state, which would otherwise put it back to 1
      attachPlaybackMemory(video, local ? local.memoryKey : videoUrl, {
        memory,
        toast,
        setRate: r => { player.playbackRate = r; },
        seek: t => { player.currentTime = t; }
      });
      lockOrientationOnFullscreen(video);
    }
    // Audio effects (normalizer, dialogue boost, volume boost…); <media-player crossorigin>
    // already makes plain files readable by Web Audio in Firefox. Audio-only files get an <audio>.
    const media = video || player.querySelector('audio');
    if (media) {
      const audio = createAudioFx(media, { notify: toast });
      window._audioFx = audio;
      attachAudioKeys(audio);
      const audioUi = createAudioControl({ fx: audio, menuHost: player });
      mountInSkin(audioUi.el, () => true, 'sap-audio');
    }
    if (cache && video) startCacheUi(video);
    addSubtitles().finally(() => {
      player.play().catch((e) => {
        console.log('Autoplay blocked:', e.message);
      });
    });
  }, { once: true });

  function startCacheUi(video) {
    let saver = null;
    badge = createSaveControl({ onSave: (mode, b) => saver(mode, b), canSavePart: () => !filePlan, menuHost: player });
    saver = attachSaver(cache, badge, saveNow);
    const saveEl = badge.el;
    mountInSkin(saveEl, () => !!badge && badge.el === saveEl);
    badge.update(cache.progress());
    if (streamType === 'hls') {
      const onTime = () => cache.setPosition(video.currentTime);
      video.addEventListener('timeupdate', onTime);
      video.addEventListener('seeking', onTime);
      return;
    }
    // A plain file: cached as byte ranges; once all of it is in, playback switches to the local
    // copy, so nothing depends on the network any more.
    startFileCache(cache, video, videoUrl).then((plan) => {
      filePlan = plan;
      window._filePlan = plan;
      if (!plan) {
        badge.destroy();
        badge = null;
        return;
      }
      onComplete(cache, () => switchToLocalCopy(video, plan));
    });
  }

  // The Save control goes into the skin's bottom control row, before picture-in-picture (put back
  // if the skin re-renders that row)
  // (the Audio button goes before Save)
  function mountInSkin(el, wanted, kind = 'sap-save') {
    const insert = () => {
      if (el.isConnected || !wanted()) return;
      const groups = player.querySelectorAll('media-community-skin [part~="controls-group"]');
      const group = groups[groups.length - 1];
      if (!group) return;
      const before = kind === 'sap-audio' ? '.sap-cache, media-pip-button, media-fullscreen-button' : 'media-pip-button, media-fullscreen-button';
      group.insertBefore(el, group.querySelector(before));
    };
    insert();
    new MutationObserver(insert).observe(player, { childList: true, subtree: true });
  }

  async function switchToLocalCopy(video, plan) {
    const blob = await cache.assemble(plan.type);
    if (!blob) return;
    const at = video.currentTime;
    const paused = video.paused;
    const rate = video.playbackRate;
    video.src = URL.createObjectURL(blob);
    await new Promise((resolve) => video.addEventListener('loadedmetadata', resolve, { once: true }));
    video.currentTime = at;
    video.playbackRate = rate;
    if (!paused) video.play().catch(() => {});
    window._playingLocalCopy = true;
  }
}
