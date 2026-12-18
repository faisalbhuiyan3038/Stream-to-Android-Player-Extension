// Shaka page: Shaka Player with Shaka's own UI (touch-friendly: big controls, double-tap seek,
// quality / captions / language / speed menus, landscape on fullscreen, keyboard shortcuts).
import shaka from 'shaka-player/dist/shaka-player.ui.js';
import 'shaka-player/dist/controls.css';
import { loadSubtitleAsVtt } from './subtitles.mjs';
import { getVideoUrl, getSubtitleList, getTitle, getPreferredHeight, getInlineId, loadableUrl, inlineMime, manifestMime } from './page-params.mjs';
import { attachPlaybackMemory, createMemory, closestHeight, makeToast } from './player-memory.mjs';
import { bufferingSettings } from './prefetch.mjs';
import { openPlayerCache } from './stream-cache.mjs';
import { registerCacheScheme, registerUnwrapFilter, shakaPlan, pickVariant } from './cache-shaka.mjs';
import { desiredHeight } from './cache-hls.mjs';
import { createSaveControl, throttle } from './cache-ui.mjs';
import { startFileCache, onComplete, saveCached, attachSaver } from './player-cache.mjs';
import { createAudioFx, prepareVideoForAudio } from './audio-fx.mjs';
import { createAudioControl, attachAudioKeys } from './audio-ui.mjs';
import { isLocalMode, chooseLocalFile } from './local-file.mjs';
import { lockOrientationOnFullscreen } from './player-memory.mjs';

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
const video = document.getElementById('video');
const container = document.getElementById('player-container');
const toast = makeToast(document.getElementById('toast'));
const memory = createMemory();

// Subtitle files detected on the source page, passed by the background script as ?subs=[{url,label,lang}]
let subtitles = getSubtitleList(window.location);
let title = getTitle(window.location);
if (title) document.title = title;

function subtitleMime(url) {
  const path = url.toLowerCase().split('?')[0];
  if (path.endsWith('.srt')) return 'text/srt';
  if (path.endsWith('.ass') || path.endsWith('.ssa')) return 'text/x-ssa';
  return 'text/vtt';
}

// Per-subtitle outcome, read by the browser tests: { label, format, via: 'converted'|'direct'|'failed' }
window._subtitleStatus = [];

async function addSubtitles(player) {
  for (const sub of subtitles) {
    const status = { label: sub.label || '', format: '', via: 'pending' };
    window._subtitleStatus.push(status);
    try {
      // Fetch and convert ourselves (SRT, ASS/SSA, TTML, YouTube XML → WebVTT): Shaka's own
      // parsers miss non-UTF-8 files and most ASS styling, and know nothing of YouTube XML.
      const { vtt, format } = await loadSubtitleAsVtt(sub);
      status.format = format;
      const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
      await player.addTextTrackAsync(blobUrl, sub.lang || 'und', 'subtitles', 'text/vtt', undefined, sub.label || '');
      status.via = 'converted';
      continue;
    } catch (e) {
      console.warn('Subtitle conversion failed, letting Shaka try the original', sub.url, e);
    }
    try {
      await player.addTextTrackAsync(sub.url, sub.lang || 'und', 'subtitles', subtitleMime(sub.url), undefined, sub.label || '');
      status.via = 'direct';
    } catch (e) {
      status.via = 'failed';
      console.warn('Could not load subtitle', sub.url, e);
    }
  }
  // Shaka 5: selecting a track shows it, selectTextTrack(null) hides captions
  const tracks = player.getTextTracks();
  if (tracks.length > 0) player.selectTextTrack(tracks[0]);
  syncNativeTracks(player);
}

// Plain files (src= mode) use the browser's own text tracks, and every added <track> can end up
// "showing" at once. Keep only Shaka's active one visible, now and after menu changes.
function syncNativeTracks(player) {
  const sync = () => {
    const active = player.getTextTracks().find(t => t.active);
    for (const tt of video.textTracks) {
      if (tt.kind === 'metadata') continue;
      const shouldShow = !!active && tt.label === (active.label || '') && tt.language === (active.language || tt.language);
      // 'hidden' tracks are still drawn by Shaka's UI text displayer, so disable them fully
      if (!shouldShow && tt.mode !== 'disabled') tt.mode = 'disabled';
    }
  };
  sync();
  player.addEventListener('textchanged', sync);
  player.addEventListener('texttrackvisibility', sync);
}

// Remembered quality: when the user picks a quality in the menu (ABR off), the height is saved
// and applied to the next video (closest available height).
// With the whole-video download on, one quality is played and downloaded (FastStream does the
// same): the remembered one, else the one closest to the screen's height.
let autoPickUntil = 0;
function applyPreferredQuality(player, { wholeVideo = false } = {}) {
  const preferred = pageHeight || memory.preferredHeight();
  const variants = player.getVariantTracks().filter(v => v.height);
  if (wholeVideo) {
    const pick = pickVariant(variants, desiredHeight(preferred));
    player.configure({ abr: { enabled: false } });
    if (pick && !pick.active) {
      autoPickUntil = Date.now() + 1500; // not a choice of the user's
      player.selectVariantTrack(pick, true);
    }
    return;
  }
  const height = closestHeight([...new Set(variants.map(v => v.height))], preferred);
  if (!height) return;
  const pick = variants.filter(v => v.height === height).sort((a, b) => b.bandwidth - a.bandwidth)[0];
  player.configure({ abr: { enabled: false } });
  autoPickUntil = Date.now() + 1500; // already remembered, or picked in the stream list (?vh=)
  player.selectVariantTrack(pick, true);
}
function watchQualityChoice(player) {
  player.addEventListener('variantchanged', () => {
    if (player.getConfiguration().abr.enabled) return; // automatic switches are not a preference
    if (Date.now() < autoPickUntil) return;
    const active = player.getVariantTracks().find(v => v.active);
    if (active && active.height) memory.setPreferredHeight(active.height);
  });
  player.addEventListener('abrstatuschanged', (e) => {
    if (e.newStatus) memory.setPreferredHeight(0); // back to "Auto"
  });
}

function cycleCaptions(player) {
  const tracks = player.getTextTracks();
  if (tracks.length === 0) return;
  const active = tracks.findIndex(t => t.active);
  if (active === -1) player.selectTextTrack(tracks[0]);
  else if (active < tracks.length - 1) player.selectTextTrack(tracks[active + 1]);
  else player.selectTextTrack(null);
  const now = player.getTextTracks().find(t => t.active);
  toast(now ? `Captions: ${now.label || now.language || 'on'}` : 'Captions off');
}

async function init() {
  if (!videoUrl) {
    errorEl.textContent = 'No video URL provided.';
    return;
  }

  shaka.polyfill.installAll();
  if (!shaka.Player.isBrowserSupported()) {
    errorEl.textContent = 'Browser not supported for Shaka Player.';
    return;
  }

  // Audio effects (normalizer, dialogue boost, volume boost…); Firefox needs the crossorigin
  // attribute before a plain file loads, or Web Audio would get silence from it
  prepareVideoForAudio(video);
  const audio = createAudioFx(video, { notify: toast });
  window._audioFx = audio;
  attachAudioKeys(audio);

  const player = new shaka.Player();
  registerUnwrapFilter(shaka, player); // disguised segments (src/segment-fix.mjs)
  // The overlay first: it gives the player its video container, and only with one does Shaka
  // draw subtitles itself (UITextDisplayer). Attached before that, HLS/DASH subtitles were left
  // to the browser's native cues, which Firefox draws tiny (~10 px) where Chrome uses ~5% of
  // the video height.
  const ui = new shaka.ui.Overlay(player, container, video);
  await player.attach(video);
  lockOrientationOnFullscreen(video);
  ui.configure({
    seekOnTaps: true,              // double-tap left/right = -/+ 10 s
    tapSeekDistance: 10,
    doubleClickForFullscreen: true,
    enableFullscreenOnRotation: true,
    forceLandscapeOnFullscreen: false,
    enableKeyboardPlaybackControls: true,
    overflowMenuButtons: ['captions', 'quality', 'language', 'playback_rate', 'picture_in_picture', 'loop', 'statistics']
  });

  // Exposed for the browser tests (and handy in the console)
  window._shakaPlayer = player;
  window._shakaUi = ui;

  // The Audio button in the control bar, before Save / fullscreen
  const audioUi = createAudioControl({ fx: audio, menuHost: container });
  addControl('sap_audio', audioUi.el);

  player.addEventListener('error', (event) => {
    const detail = event.detail;
    console.error('Shaka error:', detail);
    errorEl.textContent = `Playback error (${detail.code}): ${detail.message}`;
  });

  // "Faster buffering": Shaka has parallel segment prefetch built in (segmentPrefetchLimit
  // segments per stream ahead of the playhead) and a configurable buffer depth.
  const mobile = isMobile();
  const buffering = bufferingSettings(await readSettings(), { mobile });
  window._buffering = buffering; // read by the browser tests

  // Whole-video download while watching (FastStream-style, src/stream-cache.mjs): every segment
  // of the playing variant goes to IndexedDB, and Shaka's segment requests are served from there.
  let cache = null;
  let badge = null;
  if (buffering.wholeVideo && !local) {
    const update = throttle(c => { if (badge) badge.update(c.progress()); }, 500);
    cache = await openPlayerCache({ maxBytes: buffering.cacheBytes, parallel: buffering.parallel, mobile, onChange: update, masterUrl: videoUrl })
      .catch((e) => { console.warn('Whole-video download unavailable:', e); return null; });
    if (cache) registerCacheScheme(shaka, () => cache);
  }
  window._cache = cache;

  player.configure({
    streaming: {
      // Shaka keeps retrying a segment on its own as well (the cache retries without limit)
      retryParameters: { maxAttempts: cache ? 8 : 4, baseDelay: cache ? 500 : 100, backoffFactor: 2, fuzzFactor: 0.5, timeout: 0 },
      ...(buffering.enabled || cache ? {
        // the cache downloads in parallel itself; Shaka's prefetch would only ask it twice
        segmentPrefetchLimit: cache ? 0 : buffering.parallel,
        bufferingGoal: buffering.bufferAhead,
        bufferBehind: 30
      } : {})
    }
  });

  // 'c' cycles subtitle tracks (Shaka's own keys: space, arrows, m, f)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'c' && !e.ctrlKey && !e.metaKey && !e.altKey) cycleCaptions(player);
  });

  // Shaka's rate controller reverts direct playbackRate writes; trickPlay is what its own speed menu uses
  const playback = attachPlaybackMemory(video, local ? local.memoryKey : videoUrl, {
    memory, toast,
    setRate: r => { try { if (r === 1) player.cancelTrickPlay(); else player.trickPlay(r, false); } catch { video.playbackRate = r; } }
  });

  let subtitlesLoaded = Promise.resolve();
  try {
    // a local file is a blob: URL with no extension: Shaka is told its type (played with src=)
    await player.load(local ? videoUrl : await loadableUrl(window.location, videoUrl), null, local ? local.mime : inlineMime(window.location, videoUrl));
    playback.applyRate(); // Shaka sets the rate to 1 during load
    applyPreferredQuality(player, { wholeVideo: !!cache });
    watchQualityChoice(player);
    if (cache) startCache();
    subtitlesLoaded = addSubtitles(player);
    await subtitlesLoaded;
    video.play().catch(e => console.log('Autoplay blocked:', e.message));
  } catch (e) {
    console.error('Failed to load stream:', e);
    errorEl.textContent = `Failed to load: ${e.message || JSON.stringify(e)}`;
  }

  // A Shaka UI element in the control bar, before fullscreen / the overflow menu
  function addControl(name, el) {
    class Control extends shaka.ui.Element {
      constructor(parent, controls) {
        super(parent, controls);
        parent.appendChild(el);
      }
    }
    shaka.ui.Controls.registerElement(name, { create: (root, controls) => new Control(root, controls) });
    const list = ui.getConfiguration().controlPanelElements.filter(x => x !== name);
    const at = ['fullscreen', 'overflow_menu'].map(x => list.indexOf(x)).find(i => i >= 0);
    list.splice(at == null ? list.length : at, 0, name);
    ui.configure({ controlPanelElements: list });
  }

  // The download follows the playing variant (a quality or language change starts on the new
  // one; what is already in stays).
  function startCache() {
    let filePlan = null;
    const saveNow = async (mode) => {
      try {
        const active = player.getVariantTracks().find(t => t.active) || {};
        const name = await saveCached(cache, {
          filePlan, url: videoUrl, title, mode,
          choice: { height: active.height, bandwidth: active.videoBandwidth || active.bandwidth, audioLanguage: active.language }
        });
        if (name) toast(`Saved ${name}`);
      } catch (e) {
        toast(`Could not save: ${e.message || e}`);
      }
    };
    let saver = null;
    badge = createSaveControl({ onSave: (mode, b) => saver(mode, b), canSavePart: () => !filePlan, menuHost: container });
    saver = attachSaver(cache, badge, saveNow);
    addControl('sap_save', badge.el);
    badge.update(cache.progress());

    if (!player.getManifest()) {
      // A plain file (Shaka's src= mode): cached as byte ranges; once all of it is in, Shaka
      // reloads the local copy at the same position, so nothing depends on the network any more.
      startFileCache(cache, video, videoUrl).then((plan) => {
        filePlan = plan;
        window._filePlan = plan;
        if (!plan) {
          badge.destroy();
          badge = null;
          return;
        }
        onComplete(cache, async () => {
          await subtitlesLoaded.catch(() => {}); // a reload in the middle would add them twice
          const blob = await cache.assemble(plan.type);
          if (!blob) return;
          const at = video.currentTime;
          const paused = video.paused;
          const selected = (player.getTextTracks().find(t => t.active) || {}).label;
          await player.load(URL.createObjectURL(blob), at, plan.type || 'video/mp4');
          window._subtitleStatus = [];
          await addSubtitles(player);
          const again = player.getTextTracks().find(t => t.label === selected);
          if (selected != null && again) player.selectTextTrack(again);
          if (!paused) video.play().catch(() => {});
          window._playingLocalCopy = true;
        });
      });
      return;
    }

    let generation = 0;
    const replan = async () => {
      const mine = ++generation;
      try {
        const plan = await shakaPlan(shaka, player);
        if (mine === generation) cache.setPlan(plan);
      } catch (e) {
        console.warn('[cache] could not list the segments:', e);
      }
    };
    for (const ev of ['variantchanged', 'adaptation', 'trackschanged']) player.addEventListener(ev, replan);
    replan();
    const onTime = () => cache.setPosition(video.currentTime);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('seeking', onTime);
  }
}

if (isLocalMode(window.location)) {
  chooseLocalFile().then((file) => {
    local = file;
    videoUrl = file.url;
    title = file.title;
    subtitles = file.subtitles;
    document.title = title;
    init();
  });
} else {
  init();
}
