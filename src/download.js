// Download page: pick quality/audio, download the stream in this tab, save one MP4.
// Opened by the background like the web player (so the page's Referer/Cookie rule applies).
import shaka from 'shaka-player/dist/shaka-player.compiled.js';
import { getVideoUrl, getTitle, getSubtitleList, loadableUrl, inlineMime } from './page-params.mjs';
import { describeManifest, downloadManifest, downloadFile, safeFileName, textStreamsOf, loadTextStream, segmentUrisOf } from './downloader.mjs';
import { loadSubtitleAsVtt, parseVttCues, cuesToSrt } from './subtitles.mjs';
import { bufferingSettings } from './prefetch.mjs';
import { openStore, removeUnusedStores, IdbStore, FileStore } from './segment-store.mjs';
import { segmentKey, parseRange } from './stream-cache.mjs';
import { loadFolderPref, saveFolderPref, usableFolder } from './folder-pref.mjs';
import { registerCacheScheme } from './cache-shaka.mjs';
import { saveBlob, showDownload, canTrackDownloads } from './save-file.mjs';
import { prepareJob, runJob, outputFile, removeOutput, sweepOutputs } from './engine-b.mjs';
import { acquireSlot, queueState } from './download-queue.mjs';
import { hostInfo, runHostJob, revealFile } from './engine-c.mjs';

const $ = id => document.getElementById(id);
const url = getVideoUrl(window.location);
const title = getTitle(window.location);
const mobile = /Android|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;
const PHONE_WARN_BYTES = 500 * 1024 * 1024;

// Read by the browser tests
const state = window._download = { state: 'starting', error: null, size: 0, duration: 0, tracks: [], name: '', subtitles: [], subtitleErrors: [], fromCache: 0, fromNetwork: 0 };

// "Save" in a player: the segments it already downloaded wait in its cache database
// (src/stream-cache.mjs); they are read from there, anything missing comes from the network.
// The player also says what it plays (vh/vbw/alang), which is preselected, and the download starts
// at once (autostart).
const params = new URLSearchParams(window.location.search);
let cacheStore = null;
// partial=1: only what the player has loaded so far (like FastStream's Alt+Save); gaps are joined
const partial = params.get('partial') === '1';
let cachedKeys = new Set();
const cacheReady = params.get('cache')
  ? IdbStore.openExisting(params.get('cache')).then(async (s) => {
    cacheStore = s;
    state.cache = s.name;
    if (partial) cachedKeys = new Set(await s.keys());
  }).catch(() => { state.cache = null; })
  : Promise.resolve();

// Shaka reads the stream here too (to list qualities, it buffers a second): from the cache as well
registerCacheScheme(shaka, () => cacheStore && {
  get: (u, start, end) => cacheStore.get(segmentKey(u, start, end)).then(b => b.arrayBuffer()),
  put: () => {}
});

// A segment the player already stored, as its Blob: the MP4 is made of slices of it, so it is not
// copied into this page's store (a second copy of a 2 GB video could fill the disk). This page's
// open connection to the player's database keeps it alive: the player's deleteDatabase (on
// pagehide) waits until this page has closed too.
const cachedBlob = (u, { start, end }) => (cacheStore
  ? cacheStore.get(segmentKey(u, start, end)).then(b => { state.fromCache++; return b; }, () => null)
  : Promise.resolve(null));

async function cachedFetch(u, init = {}) {
  if (cacheStore) {
    const { start, end } = parseRange(init.headers && (init.headers.Range || init.headers.range));
    try {
      const blob = await cacheStore.get(segmentKey(u, start, end));
      state.fromCache++;
      // exactly the asked range: say so (a 200 to a Range request reads as "Range ignored")
      if (start > 0 || end != null) {
        return new Response(blob, { status: 206, headers: { 'Content-Range': `bytes ${start}-${start + blob.size - 1}/*` } });
      }
      return new Response(blob, { status: 200 });
    } catch { /* not in the cache */ }
  }
  state.fromNetwork++;
  return globalThis.fetch(u, init);
}

function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = `status ${kind}`;
}
// "Notify when a download finishes" (popup Download tab; on unless switched off)
function notifyDone(message) {
  if (pageSettings.downloadDoneNotification === false) return;
  const api = globalThis.browser || globalThis.chrome;
  try {
    Promise.resolve(api.notifications.create({ type: 'basic', iconUrl: api.runtime.getURL('icons/icon128.png'), title: 'Download finished', message: String(message).slice(0, 250) })).catch(() => {});
  } catch { /* notifications unavailable (Firefox for Android) */ }
}

function fail(e) {
  const started = ['downloading', 'missing', 'cancelled'].includes(state.state);
  state.state = 'error';
  state.error = e && e.message ? e.message : String(e);
  setStatus(state.error, 'error');
  $('start').disabled = true;
  $('cancel').hidden = true;
  if (!started) return;
  // the controls were locked at Start and the stores/player are gone: retry from a fresh page
  $('start').textContent = 'Try again';
  $('start').disabled = false;
  $('start').onclick = () => {
    const u = new URL(window.location.href);
    u.searchParams.delete('autostart');
    window.location.replace(u.href);
  };
}
const mb = n => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600); const m = Math.floor(s % 3600 / 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`; };

async function readSettings() {
  try {
    const api = globalThis.browser || globalThis.chrome;
    return ((await api.storage.local.get('settings')) || {}).settings || {};
  } catch {
    return {};
  }
}

// Segments wait in IndexedDB (on disk) rather than in RAM; one database per download tab,
// deleted when the tab goes away (the saved file is not affected: the browser has it by then).
let storePromise = null;
function getStore() {
  if (!storePromise) {
    storePromise = openStore().then((store) => {
      state.storage = store.kind;
      window.addEventListener('pagehide', () => { store.destroy(); });
      return store;
    });
  }
  return storePromise;
}
removeUnusedStores().catch(() => {});

// ─── optional: save straight to a folder ──────────────────────────────────────
// Chromium desktop (File System Access): the segments wait as files in "<name>.parts" inside a
// folder the user picks, and the MP4 is written there, instead of browser storage + a download.
// Off by default. Useful in incognito windows, where Chromium keeps the page's storage in memory
// (a download there costs its own size in RAM until it is saved). The folder picker needs a
// click, so it is not offered when the page starts by itself (a player's Save).
const folderPossible = typeof window.showDirectoryPicker === 'function' && params.get('autostart') !== '1';
let folder = null; // { dir, store } once a folder was chosen

// The option and the folder are remembered (src/folder-pref.mjs): on disk in normal windows, until
// the last private window closes in incognito.
let savedFolder = null; // the remembered FileSystemDirectoryHandle
let prefLoaded = Promise.resolve();

function showSavedFolder() {
  $('folder-current').textContent = savedFolder ? `Folder: ${savedFolder.name}` : '';
  $('folder-change').textContent = savedFolder ? 'Change folder' : 'Choose folder';
}

async function pickFolder() {
  let dir;
  try {
    dir = await window.showDirectoryPicker({ id: 'sap-download', mode: 'readwrite' });
  } catch (e) {
    throw new Error(e && e.name === 'AbortError' ? 'No folder chosen.' : `Could not use that folder (${(e && e.message) || e}).`);
  }
  savedFolder = dir;
  await saveFolderPref({ on: $('to-folder').checked, dir });
  showSavedFolder();
  return dir;
}

function setupFolderOption() {
  if (!folderPossible) return;
  const ext = globalThis.chrome && globalThis.chrome.extension;
  $('folder-note').textContent = ext && ext.inIncognitoContext
    ? 'Incognito windows keep downloads in memory until they are saved. With this, the parts go to disk as they arrive (a temporary folder next to the file, removed when it is done). Your choice is remembered until you close all private windows.'
    : 'The parts wait in a temporary folder next to the file and are removed when it is done. Your choice is remembered.';
  $('folder-field').hidden = false;
  prefLoaded = loadFolderPref().then((pref) => {
    savedFolder = pref.dir;
    // a tick made before the saved choice arrived wins
    if (pref.on) $('to-folder').checked = true;
    showSavedFolder();
    state.folderPrefLoaded = true;
  });
  $('to-folder').addEventListener('change', async () => {
    await prefLoaded; // keep a remembered folder that has not been read yet
    saveFolderPref({ on: $('to-folder').checked, dir: savedFolder });
  });
  $('folder-change').addEventListener('click', async () => {
    try {
      await pickFolder();
      $('to-folder').checked = true;
      await saveFolderPref({ on: true, dir: savedFolder });
    } catch (e) {
      if (!/No folder chosen/.test(e.message)) setStatus(e.message, 'error');
    }
  });
}

// Called first in the Start click (the picker or the permission prompt needs that click). Resolves
// null when the option is off; throws when the user closes the picker.
async function chooseFolder(fileName) {
  if (!folderPossible || !$('to-folder').checked) return null;
  await prefLoaded;
  const dir = (await usableFolder(savedFolder)) || await pickFolder();
  const store = await FileStore.open(dir, `${fileName}.parts`);
  folder = { dir, store };
  state.storage = 'folder';
  window.addEventListener('pagehide', () => { store.destroy(); });
  return store;
}

// "name.mp4", or "name (2).mp4" … when the folder has one already
async function freeName(dir, name) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    try { await dir.getFileHandle(candidate); } catch { return candidate; }
  }
}

// Streams the Blob (slices of the part files) into a new file: disk to disk, not through RAM.
// onBytes(written) while copying; Chromium then checks the file when it is closed (seconds for a
// large one), reported as onBytes(null).
async function writeToFolder(dir, name, blob, onBytes = () => {}) {
  const fileName = await freeName(dir, name);
  const handle = await dir.getFileHandle(fileName, { create: true });
  let written = 0;
  const count = new TransformStream({
    transform(chunk, c) { written += chunk.byteLength; onBytes(written); c.enqueue(chunk); },
    flush() { onBytes(null); }
  });
  await blob.stream().pipeThrough(count).pipeTo(await handle.createWritable());
  return fileName;
}

// Start click, before anything else: the folder store, or browser storage. null = stop (no folder).
async function storeForStart() {
  const name = $('name').value && $('name').value.trim() ? $('name').value.trim() : 'video.mp4';
  try {
    return (await chooseFolder(name)) || await getStore();
  } catch (e) {
    setStatus(e.message, 'error');
    return null;
  }
}

// Saved straight to the download folder through the downloads API (no "Save as" dialog unless
// the setting "Ask where to save" is on); src/save-file.mjs falls back to an <a download> link.
let pageSettings = {};
function downloadBlob(name, blob) {
  return saveBlob(blob, name, { ask: !!pageSettings.askWhereToSave });
}

async function save(result, name) {
  state.name = name;
  const saved = await saveBlob(result.blob, name, { ask: !!pageSettings.askWhereToSave });
  state.downloadId = saved.id;
  state.saveState = saved.id == null ? 'link' : 'saving';
  saved.done.then((r) => {
    if (saved.id == null) return;
    state.saveState = r.state;
    state.savedFile = r.filename || '';
    if (r.state === 'complete') {
      $('show-file').hidden = false;
      $('show-file').onclick = () => showDownload(saved.id);
    } else if (r.state === 'interrupted') {
      // the segments are still here: Save again writes it once more
      setStatus(`Saving ${name} broke off${r.error ? ` (${r.error})` : ''}. Tap Save again to try once more.`, 'error');
    }
  });
  // keep the blob for "Save again"; it is released when the tab closes
  return saved.href;
}

// ─── subtitles ───────────────────────────────────────────────────────────────
// Two sources: subtitle files the extension found on the page (?subs=, the same list the players
// get) and subtitle tracks listed in the HLS/DASH manifest. Both go into the MP4 as text tracks;
// a plain video file is saved as it is, so its subtitles can only be .srt files.
let subtitleChoices = [];

function showSubtitleChoices(list, { embed }) {
  subtitleChoices = list;
  state.subtitleChoices = list.map(c => ({ label: c.label, language: c.language, source: c.source }));
  if (!list.length) return;
  $('subs-list').replaceChildren(...list.map((c, i) => {
    const row = document.createElement('label');
    row.className = 'check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = true;
    input.dataset.index = String(i);
    const text = document.createElement('span');
    text.textContent = [c.label, c.language && c.language !== 'und' && c.language !== c.label ? c.language : ''].filter(Boolean).join(' · ');
    row.append(input, text);
    return row;
  }));
  $('subs-files-row').hidden = !embed;
  $('subs-note').textContent = embed
    ? 'Added to the MP4 as subtitle tracks (VLC, MX Player, mpv and most video players show them; browsers do not).'
    : 'This video is saved as it is, so the subtitles are saved next to it as .srt files.';
  $('subs-field').hidden = false;
}

const chosenSubtitles = () => [...$('subs-list').querySelectorAll('input:checked')].map(i => subtitleChoices[Number(i.dataset.index)]);

function lockSubtitleChoices() {
  for (const input of $('subs-field').querySelectorAll('input')) input.disabled = true;
}

// Loads the chosen subtitles as cues. A subtitle that fails is skipped (and named), not fatal.
async function loadChosenSubtitles({ signal, parallel }) {
  const out = [];
  for (const c of chosenSubtitles()) {
    try {
      let cues;
      let base = 'output';
      if (c.source === 'manifest') {
        ({ cues, base } = await loadTextStream(c.stream, { signal, parallel, fetchFn: cachedFetch }));
      } else {
        cues = parseVttCues((await loadSubtitleAsVtt(c.sub)).vtt);
      }
      if (!cues.length) throw new Error('no cues');
      out.push({ cues, base, language: c.language, label: c.label });
    } catch (e) {
      if (signal && signal.aborted) throw new Error('Cancelled');
      state.subtitleErrors.push(`${c.label}: ${e.message || e}`);
    }
  }
  state.subtitles = out.map(t => ({ label: t.label, language: t.language, cues: t.cues.length, base: t.base }));
  return out;
}

// "Show S01E02.mp4" + English → "Show S01E02.en.srt" (the label when there is no language)
// zero: the media time that became 0 in the MP4 (for cues on the media timeline)
function saveSrtFiles(tracks, videoName, zero = 0, write = downloadBlob) {
  const writes = [];
  const stem = videoName.replace(/\.[^.]+$/, '') || 'video';
  const used = new Set();
  for (const t of tracks) {
    const base = (t.language && t.language !== 'und' ? t.language : t.label || 'subtitles').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
    let tag = base;
    for (let n = 2; used.has(tag); n++) tag = `${base}_${n}`;
    used.add(tag);
    const shift = t.base === 'media' ? zero : 0;
    const cues = shift ? t.cues.map(c => ({ start: c.start - shift, end: c.end - shift, text: c.text })).filter(c => c.end > 0) : t.cues;
    const blob = new Blob(['\ufeff' + cuesToSrt(cues)], { type: 'application/x-subrip' });
    writes.push(write(`${stem}.${tag}.srt`, blob));
  }
  state.srtFiles = tracks.length;
  return Promise.all(writes);
}

function pageSubtitles() {
  return getSubtitleList(window.location).map(s => ({ source: 'file', label: s.label || 'Subtitles', language: s.lang || 'und', sub: s }));
}

const isManifest = u => /\.(m3u8|m3u|mpd)(?:[?#]|$)/i.test(u.split('#')[0]) || /\/manifest(\(|\b)/i.test(u);

let storageKind = 'indexeddb';

async function main() {
  // Open the segment storage up front, so the size warning knows where segments will wait
  storageKind = (await getStore()).kind;
  await cacheReady;
  if (!url) return fail(new Error('No video URL given.'));
  $('source').textContent = url;
  setupFolderOption();
  const settings = await readSettings();
  pageSettings = settings;
  // the engine chosen last time; a player's Save always uses this page's own engine (its cache)
  $('engine').value = ['auto', 'a', 'b'].includes(settings.downloadEngine) ? settings.downloadEngine : 'auto';
  if (params.get('cache')) { $('engine').value = 'a'; $('engine').disabled = true; }
  // Engine C (desktop ffmpeg through the native host): offered once the host answers
  if (!params.get('cache') && isManifest(url) && !mobile) {
    hostInfo().then((h) => {
      state.hostInfo = h;
      if (!h || [...$('engine').options].some(o => o.value === 'c')) return;
      $('engine').add(new Option('Desktop ffmpeg (native host, saves straight into Downloads)', 'c'));
      if (settings.downloadEngine === 'c' && !$('engine').disabled) { $('engine').value = 'c'; $('mode-field').hidden = false; }
    });
  }
  $('engine').onchange = () => { rememberEngine($('engine').value); $('mode-field').hidden = $('engine').value === 'a'; };
  $('mode-field').hidden = $('engine').value === 'a';
  $('mode').onchange = () => {
    // audio only is ffmpeg's
    if ($('mode').value !== 'download' && $('engine').value === 'a') $('engine').value = 'b';
  };
  const parallel = bufferingSettings(settings, { mobile }).parallel;
  let controller = null;

  if (!isManifest(url)) {
    // A plain file: no choices, just download it
    const ext = (url.split(/[?#]/)[0].match(/\.(mp4|m4v|webm|mkv|mov|ts|mp3|m4a)$/i) || [, 'mp4'])[1].toLowerCase();
    $('name').value = safeFileName(title || decodeURIComponent(url.split(/[?#]/)[0].split('/').pop().replace(/\.[^.]+$/, '')), ext);
    showSubtitleChoices(pageSubtitles(), { embed: false });
    setStatus('Ready.');
    state.state = 'ready';
    $('start').disabled = false;
    $('start').onclick = async () => {
      const store = await storeForStart();
      if (!store) return;
      controller = new AbortController();
      $('start').disabled = true;
      $('to-folder').disabled = true;
      $('folder-change').disabled = true;
      $('cancel').hidden = false;
      $('progress').hidden = false;
      state.state = 'downloading';
      lockSubtitleChoices();
      if (!(await waitForTurn(controller.signal))) return;
      try {
        if (engineChoice() === 'b' || $('mode').value !== 'download') {
          $('engine').disabled = true;
          $('mode').disabled = true;
          return await runEngineB({ choice: { mode: $('mode').value } });
        }
        const subs = await loadChosenSubtitles({ signal: controller.signal, parallel });
        const result = await downloadFile(url, {
          store,
          signal: controller.signal,
          onProgress: p => {
            $('progress').max = p.total || 1;
            $('progress').value = p.total ? p.done : 0;
            setStatus(`${mb(p.bytes)} downloaded`);
          }
        });
        await finish(result, $('name').value, result.type, subs, true);
      } catch (e) {
        if (engineChoice() === 'auto' && state.engine !== 'b' && worthEngineB(e) && !controller.signal.aborted) {
          try { return await runEngineB({ choice: { mode: 'download' }, reason: `The fast engine failed (${e.message}).` }); } catch (e2) { e = e2; }
        }
        if (folder) folder.store.destroy();
        fail(e);
      } finally {
        endTurn();
      }
    };
    $('cancel').onclick = () => controller && controller.abort();
    return;
  }

  // A manifest: let Shaka parse it (it also starts buffering a second of video, which is harmless)
  shaka.polyfill.installAll();
  const player = new shaka.Player();
  const video = document.createElement('video');
  video.muted = true;
  await player.attach(video);
  player.configure({ streaming: { bufferingGoal: 1, rebufferingGoal: 0 } });
  try {
    await player.load(await loadableUrl(window.location, url), null, inlineMime(window.location, url));
  } catch (e) {
    return fail(new Error(`Could not read the stream (${e.code || e.message || e}).`));
  }
  const manifest = player.getManifest();
  const info = describeManifest(manifest);
  // diagnostics (tests, console): what Shaka made of the playlist
  state.manifestDuration = info.duration;
  state.streams = (manifest.variants || []).slice(0, 4).map(v => ({
    video: v.video ? { id: v.video.id, mime: v.video.mimeType, codecs: v.video.codecs } : null,
    audio: v.audio ? { id: v.audio.id, mime: v.audio.mimeType, codecs: v.audio.codecs } : null
  }));
  if (info.drm) return fail(new Error('This stream is DRM-protected and cannot be downloaded.'));
  // live: recorded by ffmpeg (Engine B) until Stop
  if (info.live) {
    state.live = true;
    $('engine').value = 'b';
    $('engine').disabled = true;
    $('start').textContent = 'Record';
    $('warning').hidden = false;
    $('warning').textContent = 'This is a live stream: it is recorded from now until you press "Stop and save".';
  }

  $('name').value = safeFileName(partial ? `${title || 'video'} (part)` : (title || 'video'), 'mp4');
  if (partial) {
    state.partial = true;
    $('warning').hidden = false;
  }
  const quality = $('quality');
  for (const v of info.videos) {
    const o = document.createElement('option');
    o.value = v.id;
    o.textContent = `${v.height ? v.height + 'p' : 'Video'}${v.bandwidth ? ` · ${(v.bandwidth / 1e6).toFixed(1)} Mbit/s` : ''}`;
    quality.appendChild(o);
  }
  const audioSel = $('audio');
  for (const a of info.audios) {
    const o = document.createElement('option');
    o.value = a.id;
    o.textContent = [a.label, a.language !== 'und' ? a.language : '', a.channels ? `${a.channels} ch` : ''].filter(Boolean).join(' · ') || 'Audio';
    audioSel.appendChild(o);
  }
  // Preferred quality and audio language (popup Download tab; vid-downloader km()/Em())
  const prefHeight = Number(settings.preferredResolution) || 0;
  if (prefHeight && info.videos.length) {
    const fit = info.videos.filter(v => v.height && v.height <= prefHeight);
    const pick = fit.length ? fit[0] : info.videos[info.videos.length - 1]; // best that fits, else the lowest
    quality.value = String(pick.id);
  }
  const langPref = settings.preferredAudioLanguage || 'browser';
  const lang = langPref === 'browser' ? (navigator.language || '').split('-')[0] : langPref === 'none' ? '' : langPref;
  const preferred = lang && info.audios.find(a => a.language && a.language.split('-')[0] === lang);
  if (preferred) audioSel.value = String(preferred.id);
  // What the player was playing (and has in its cache)
  const vh = Number(params.get('vh')) || 0;
  if (vh) {
    const vbw = Number(params.get('vbw')) || 0;
    const same = info.videos.filter(v => v.height === vh).sort((a, b) => Math.abs(a.bandwidth - vbw) - Math.abs(b.bandwidth - vbw));
    if (same.length) quality.value = String(same[0].id);
  }
  const alang = params.get('alang');
  if (alang) {
    const a = info.audios.find(x => x.language === alang) || info.audios.find(x => x.language && x.language.split('-')[0] === alang.split('-')[0]);
    if (a) audioSel.value = String(a.id);
  }
  $('quality-field').hidden = info.videos.length === 0;
  $('audio-field').hidden = info.audios.length === 0;
  $('choices').hidden = false;

  // Subtitles: the manifest's own text tracks, then the files found on the page (minus the
  // segments of those manifest tracks, which the page may have fetched one by one)
  const fromManifest = textStreamsOf(manifest);
  const manifestUris = new Set();
  for (const t of fromManifest) {
    try { for (const u of await segmentUrisOf(t.stream)) manifestUris.add(u); } catch { /* listed anyway */ }
  }
  showSubtitleChoices([
    ...fromManifest.map(t => ({ source: 'manifest', label: t.label, language: t.language, stream: t.stream })),
    ...pageSubtitles().filter(c => !manifestUris.has(c.sub.url))
  ], { embed: true });

  const estimate = () => {
    const v = info.videos.find(x => String(x.id) === quality.value);
    const a = info.audios.find(x => String(x.id) === audioSel.value);
    const bits = ((v && v.bandwidth) || 0) + ((a && a.bandwidth) || 0);
    const bytes = bits * info.duration / 8;
    $('estimate').textContent = `${clock(info.duration)}${bytes ? ` · about ${mb(bytes)}` : ''}`;
    // Segments wait on disk (IndexedDB); only if the browser refused that do they wait in RAM
    let warning = '';
    if (storageKind === 'memory' && mobile && bytes > PHONE_WARN_BYTES) {
      warning = 'This browser does not allow storing the download on disk here (private mode?), so the whole video stays in memory until it is saved. On a phone, a lower quality is safer.';
    } else if (bytes > 1024 * 1024 * 1024) {
      warning = cacheStore
        ? `Needs up to ${mb(bytes * 2)} of free storage (the player's copy, then the saved file).`
        : `Needs about ${mb(bytes * 2)} of free storage while it downloads (the segments, then the saved file).`;
    }
    if (partial) warning = 'Only the part the player has loaded so far is saved; missing stretches are skipped.';
    $('warning').hidden = !warning;
    $('warning').textContent = warning;
  };
  quality.onchange = estimate;
  audioSel.onchange = estimate;
  estimate();

  setStatus('Ready.');
  state.state = 'ready';
  $('start').disabled = false;
  if (params.get('autostart') === '1') setTimeout(() => $('start').click(), 0);
  $('start').onclick = async () => {
    const store = await storeForStart();
    if (!store) return;
    controller = new AbortController();
    $('start').disabled = true;
    $('to-folder').disabled = true;
    $('folder-change').disabled = true;
    quality.disabled = true;
    audioSel.disabled = true;
    lockSubtitleChoices();
    $('cancel').hidden = false;
    $('progress').hidden = false;
    state.state = 'downloading';
    $('engine').disabled = true;
    $('mode').disabled = true;
    // a live recording never ends by itself: it does not wait for, or hold, a queue slot
    if (!state.live && !(await waitForTurn(controller.signal))) return;
    try {
      await startChosen(store);
    } finally {
      endTurn();
    }
  };
  const startChosen = async (store) => {
    // what the user picked, for Engine B (it parses the stream itself)
    const chosenVideo = info.videos.find(x => String(x.id) === quality.value);
    const chosenAudio = info.audios.find(x => String(x.id) === audioSel.value);
    const choiceB = {
      height: chosenVideo ? chosenVideo.height : 0, bandwidth: chosenVideo ? chosenVideo.bandwidth : 0,
      language: chosenAudio && chosenAudio.language !== 'und' ? chosenAudio.language : '', audioLabel: chosenAudio ? chosenAudio.label : '',
      mode: $('mode').value
    };
    if (engineChoice() === 'c') {
      try {
        player.destroy().catch(() => {});
        return await runEngineC({ choice: choiceB, duration: info.duration, live: !!state.live });
      } catch (e) {
        fail(e.message === 'Cancelled' ? new Error('Cancelled.') : e);
        if (e.message === 'Cancelled') state.state = 'cancelled';
        return;
      }
    }
    if (state.live || engineChoice() === 'b' || $('mode').value !== 'download') {
      try {
        player.destroy().catch(() => {});
        return await runEngineB({ choice: choiceB, duration: info.duration, live: !!state.live });
      } catch (e) {
        if (folder) folder.store.destroy();
        fail(e.message === 'Cancelled' ? new Error('Cancelled.') : e);
        if (e.message === 'Cancelled') state.state = 'cancelled';
        return;
      }
    }
    try {
      let text = [];
      if (chosenSubtitles().length) {
        setStatus('Loading subtitles…');
        text = await loadChosenSubtitles({ signal: controller.signal, parallel });
      }
      const result = await downloadManifest({
        text,
        store,
        shaka, manifest, parallel, signal: controller.signal, fetchFn: cachedFetch, cachedBlob,
        keep: partial && cacheStore ? (u, r) => cachedKeys.has(segmentKey(u, r.start, r.end)) : null,
        // expired links: read the playlist again (a second Shaka instance, its links fresh)
        refresh: partial ? null : () => reloadManifest(),
        masterUrl: url,
        onMissing: askAboutMissing,
        choice: {
          videoId: info.videos.length ? Number(quality.value) : null,
          audioId: info.audios.length ? Number(audioSel.value) : null
        },
        onProgress: p => {
          $('progress').max = p.total;
          $('progress').value = p.done;
          if (p.phase) {
            setStatus(`${p.phase === 'convert' ? 'Converting' : 'Putting the MP4 together:'} segment ${p.done} of ${p.total}…`);
            return;
          }
          const speed = p.seconds > 0 ? ` · ${mb(p.bytes / p.seconds)}/s` : '';
          setStatus(`Segment ${p.done} of ${p.total} · ${mb(p.bytes)}${speed}`);
        }
      });
      player.destroy().catch(() => {});
      for (const p of reloaded.splice(0)) p.destroy().catch(() => {});
      if (result.missing) state.missing = result.missing;
      setStatus('Putting the MP4 together…');
      await finish(result, $('name').value, 'video/mp4', text, $('subs-files').checked);
    } catch (e) {
      const cancelled = !state.switchToB && (e.message === 'Cancelled' || (controller && controller.signal.aborted));
      if (state.switchToB || (!cancelled && engineChoice() === 'auto' && state.engine !== 'b' && worthEngineB(e))) {
        try {
          player.destroy().catch(() => {});
          return await runEngineB({ choice: choiceB, duration: info.duration, reason: `The fast engine could not finish (${e.message}).` });
        } catch (e2) { e = e2; }
      }
      if (folder) folder.store.destroy();
      fail(e.message === 'Cancelled' || (controller && controller.signal.aborted) ? new Error('Cancelled.') : e);
      if (controller && controller.signal.aborted) state.state = 'cancelled';
    }
  };
  $('cancel').onclick = () => controller && controller.abort();
}

// ─── Download queue (vid-downloader's maxConcurrentDownloads) ────────────────
// At most `maxConcurrentDownloads` pages download at once (0 = no limit); the others wait here
// after Start, with "Start now" to skip the wait. A player's Save (its cache) never waits.
let releaseTurn = null;
async function waitForTurn(signal) {
  const limit = params.get('cache') ? 0 : (pageSettings.maxConcurrentDownloads ?? 3);
  const skip = new AbortController();
  let timer = null;
  const show = async () => {
    const q = await queueState().catch(() => ({ running: 0, waiting: 0 }));
    if (state.state !== 'queued') return;
    const ahead = Math.max(0, q.waiting - 1);
    setStatus(`Waiting: ${q.running || limit} download${(q.running || limit) === 1 ? ' is' : 's are'} running (at most ${limit} at once)${ahead ? `, ${ahead} more waiting` : ''}. It starts by itself when one finishes.`);
  };
  try {
    releaseTurn = await acquireSlot(limit, {
      signal,
      skip: skip.signal,
      onWait: () => {
        state.state = 'queued';
        $('start-now').hidden = false;
        $('start-now').onclick = () => skip.abort();
        show();
        timer = setInterval(show, 1500);
      }
    });
  } catch {
    fail(new Error('Cancelled.'));
    state.state = 'cancelled';
    return false;
  } finally {
    clearInterval(timer);
    $('start-now').hidden = true;
  }
  if (state.state === 'queued') {
    state.state = 'downloading';
    setStatus('Starting…');
  }
  return true;
}
function endTurn() {
  if (releaseTurn) releaseTurn();
  releaseTurn = null;
}

// ─── Engine B (vid-downloader's ffmpeg) ───────────────────────────────────────
// The engine select is remembered (settings.downloadEngine). Automatic = this page's own
// downloader (Engine A), and ffmpeg (Engine B) when A cannot do the stream or fails. A player's
// Save uses A (it reads the player's cache). Audio only and live recordings are B's.
async function rememberEngine(value) {
  try {
    const api = globalThis.browser || globalThis.chrome;
    const r = await api.storage.local.get('settings');
    await api.storage.local.set({ settings: { ...((r && r.settings) || {}), downloadEngine: value } });
  } catch { /* not remembered */ }
}
function engineChoice() {
  return $('engine').value || 'auto';
}
// A failure A could not get past that B may: anything except a cancel or DRM
function worthEngineB(e) {
  const msg = String((e && e.message) || e || '');
  return !/^Cancelled/.test(msg) && !/DRM/.test(msg);
}
let engineBOutput = null; // OPFS file name of the last Engine B result (removed once saved)
window.addEventListener('pagehide', () => { if (engineBOutput) removeOutput(engineBOutput); });
sweepOutputs();

// choice: { height, bandwidth, language, audioLabel, mode }, duration: expected (for progress)
async function runEngineB({ choice = {}, duration = 0, live = false, reason = '' } = {}) {
  state.engine = 'b';
  state.engineReason = reason;
  setStatus(`${reason ? `${reason} Trying ffmpeg… ` : ''}Preparing the ffmpeg download…`);
  $('missing').hidden = true;
  const nameField = $('name').value && $('name').value.trim() ? $('name').value.trim() : 'video.mp4';
  const stem = nameField.replace(/\.[^.]+$/, '');
  const prep = await prepareJob({ url, inline: params.get('inline') || '', title: stem, choice });
  const container = prep.container || 'mp4';
  const fileName = `${stem}${choice.mode === 'extract-audio' && pageSettings.addMediaTypeSuffix !== false ? '_audio' : ''}.${container}`;
  const total = Number(prep.duration || duration) || 0;
  state.engineB = { container, type: prep.type, live: !!(live || prep.isLive) };
  const run = runJob(prep.job, {
    onProgress: (p) => {
      state.engineBProgress = p;
      if (total && p.seconds != null) { $('progress').max = total; $('progress').value = Math.min(total, p.seconds); }
      const parts = [p.seconds != null ? clock(p.seconds) + (total ? ` of ${clock(total)}` : '') : '', p.bytes ? mb(p.bytes) : '', p.segments ? `${p.segments} pieces` : ''].filter(Boolean);
      setStatus(`${state.engineB.live ? 'Recording' : 'ffmpeg'} · ${parts.join(' · ')}`);
    }
  });
  $('cancel').hidden = false;
  $('cancel').onclick = () => { state.state = 'cancelled'; run.cancel(); };
  if (state.engineB.live) {
    $('stop').hidden = false;
    $('stop').onclick = () => { $('stop').disabled = true; setStatus('Finishing the recording…'); run.stop(); };
  }
  const res = await run.done;
  $('stop').hidden = true;
  state.engineBResult = { success: res.success, totalBytes: res.totalBytes, isPartial: !!res.isPartial, message: res.message || '', code: res.code };
  if (state.state === 'cancelled' || (res.canceled && !state.engineB.live)) {
    if (res.opfsFileName) removeOutput(res.opfsFileName);
    throw new Error('Cancelled');
  }
  if (!res.opfsFileName || !(res.totalBytes > 300)) {
    const tail = (res.stderr || '').trim().split(/\r?\n/).slice(-3).join(' · ');
    throw new Error(`ffmpeg could not download this stream (${res.message || 'no output'})${tail ? `: ${tail}` : ''}`);
  }
  engineBOutput = res.opfsFileName;
  const file = await outputFile(res.opfsFileName);
  const mime = container === 'mp4' ? 'video/mp4' : container === 'webm' ? 'video/webm' : container === 'm4a' ? 'audio/mp4' : container === 'mp3' ? 'audio/mpeg' : 'video/x-matroska';
  const blob = file.type ? file : new Blob([file], { type: mime });
  // honest result (vid-downloader bg:7923): stopped early or shorter than the stream
  const partialNote = res.isPartial && !state.engineB.live ? 'ffmpeg stopped before the end: the file is incomplete.' : '';
  await finish({ blob, size: blob.size, duration: 0, tracks: [], engine: 'b', partialNote }, fileName, mime, [], false);
}

// ─── Engine C (the desktop's ffmpeg through the native host) ───────────────────
// vid-downloader's CoApp way: its "coapp" job builder (background), run by native ffmpeg, which
// writes straight into the download folder. Chosen on purpose only (Automatic stays A → B).
async function runEngineC({ choice = {}, duration = 0, live = false } = {}) {
  state.engine = 'c';
  setStatus('Preparing the desktop ffmpeg download…');
  $('missing').hidden = true;
  const nameField = $('name').value && $('name').value.trim() ? $('name').value.trim() : 'video.mp4';
  const stem = nameField.replace(/\.[^.]+$/, '');
  const prep = await prepareJob({ url, inline: params.get('inline') || '', title: stem, choice, engine: 'c' });
  const container = prep.container || 'mp4';
  const fileName = safeFileName(`${stem}${choice.mode === 'extract-audio' && pageSettings.addMediaTypeSuffix !== false ? '_audio' : ''}`, container);
  const total = Number(prep.duration || duration) || 0;
  const isLive = !!(live || prep.isLive);
  state.engineC = { container, type: prep.type, live: isLive };
  const run = runHostJob(prep.job, {
    filename: fileName,
    live: isLive,
    onProgress: (p) => {
      state.engineCProgress = p;
      if (total && p.seconds) { $('progress').max = total; $('progress').value = Math.min(total, p.seconds); }
      const parts = [p.seconds ? clock(p.seconds) + (total ? ` of ${clock(total)}` : '') : '', p.bytes ? mb(p.bytes) : '', p.speed && p.speed !== 'N/A' ? p.speed : ''].filter(Boolean);
      setStatus(`${isLive ? 'Recording' : 'Desktop ffmpeg'} · ${parts.join(' · ')}`);
    }
  });
  $('cancel').hidden = false;
  $('cancel').onclick = () => { state.state = 'cancelled'; run.cancel(); };
  if (isLive) {
    $('stop').hidden = false;
    $('stop').onclick = () => { $('stop').disabled = true; setStatus('Finishing the recording…'); run.stop(); };
  }
  const started = await run.started;
  state.engineCStarted = started;
  const res = await run.done;
  $('stop').hidden = true;
  state.engineCResult = res;
  if (res.cancelled || state.state === 'cancelled') throw new Error('Cancelled');
  if (res.error || !(res.size > 0)) throw new Error(`Desktop ffmpeg could not download this stream: ${String(res.error || 'no output').split(/\r?\n/).slice(-3).join(' · ')}`);
  Object.assign(state, { state: 'done', size: res.size, duration: 0, tracks: [], name: res.path, savedPath: res.path });
  $('cancel').hidden = true;
  $('progress').value = $('progress').max;
  const left = (started.dropped || []).length ? ` (this ffmpeg lacks ${started.dropped.join(', ')}; left out)` : '';
  setStatus(`Saved ${res.path} (${mb(res.size)}).${left}`, 'done');
  notifyDone(`Saved ${res.path}`);
  $('show-file').hidden = false;
  $('show-file').onclick = () => revealFile(res.path, (state.hostInfo && state.hostInfo.os) || navigator.platform);
}

// Pieces that failed after every retry: Retry them, or save without that stretch (left out of
// every track so sound and picture stay together).
function askAboutMissing({ count, total, seconds, error }) {
  state.state = 'missing';
  state.missingAsked = { count, total, seconds };
  $('missing-text').textContent = `${count} of ${total} pieces could not be loaded (about ${clock(Math.max(1, seconds))} of the video${error && error.status ? `, HTTP ${error.status}` : ''}).`;
  $('missing').hidden = false;
  return new Promise((resolve) => {
    const answer = (a) => { $('missing').hidden = true; state.state = 'downloading'; resolve(a); };
    $('missing-retry').onclick = () => answer('retry');
    $('missing-save').onclick = () => answer('save');
    $('missing-engine-b').onclick = () => { state.switchToB = true; answer('cancel'); };
    $('cancel').addEventListener('click', () => answer('cancel'), { once: true });
  });
}

// The manifest read again by a new Shaka instance (fresh signed links). Kept until the download
// ends: Shaka loads segment lists lazily through it.
const reloaded = [];
async function reloadManifest() {
  const p = new shaka.Player();
  reloaded.push(p);
  const v = document.createElement('video');
  v.muted = true;
  await p.attach(v);
  p.configure({ streaming: { bufferingGoal: 1, rebufferingGoal: 0 } });
  await p.load(await loadableUrl(window.location, url), null, inlineMime(window.location, url));
  return p.getManifest();
}

async function finish(result, name, type, subtitles = [], srtFiles = false) {
  let fileName = name && name.trim() ? name.trim() : 'video.mp4';
  if (folder) {
    setStatus('Writing the file to the folder…');
    $('progress').max = result.blob.size || 1;
    let shown = 0;
    fileName = await writeToFolder(folder.dir, fileName, result.blob, n => {
      if (n === null) { setStatus('Finishing the file (the browser checks it before it appears)…'); return; }
      $('progress').value = n;
      if (n - shown < 4 * 1024 * 1024 && n < result.blob.size) return;
      shown = n;
      setStatus(`Writing the file to the folder: ${mb(n)} of ${mb(result.blob.size)}…`);
    });
    if (srtFiles && subtitles.length) await saveSrtFiles(subtitles, fileName, result.zero || 0, (n, b) => writeToFolder(folder.dir, n, b));
    await folder.store.destroy(); // the parts; the file is complete on disk
  } else {
    await save(result, fileName, type);
    if (srtFiles && subtitles.length) saveSrtFiles(subtitles, fileName, result.zero || 0);
  }
  Object.assign(state, { state: 'done', size: result.size, duration: result.duration || 0, tracks: result.tracks || [], name: fileName, peakHeld: result.peakHeld, storage: result.storage, stored: result.stored });
  $('cancel').hidden = true;
  $('progress').value = $('progress').max;
  const embedded = (result.tracks || []).filter(t => t.handler === 'sbtl').length;
  const subNote = [
    embedded ? `${embedded} subtitle track${embedded > 1 ? 's' : ''} inside` : '',
    srtFiles && subtitles.length ? `${subtitles.length} .srt file${subtitles.length > 1 ? 's' : ''}` : '',
    state.subtitleErrors.length ? `skipped ${state.subtitleErrors.join('; ')}` : ''
  ].filter(Boolean).join(' · ');
  setStatus(`Saved ${fileName} to ${folder ? 'the folder you chose' : pageSettings.askWhereToSave && await canTrackDownloads() ? 'the place you choose' : 'your downloads'} (${mb(result.size)}${result.duration ? `, ${clock(result.duration)}` : ''}).${subNote ? ` Subtitles: ${subNote}.` : ''}${result.missing ? ` ${result.missing.count} piece${result.missing.count > 1 ? 's' : ''} left out (about ${clock(Math.max(1, result.missing.seconds))}).` : ''}`, result.missing ? 'warning' : 'done');
  $('warning').hidden = !result.partialNote;
  if (result.partialNote) $('warning').textContent = result.partialNote;
  state.engine = result.engine || state.engine || 'a';
  notifyDone(`Saved ${fileName}${result.missing ? ` (${result.missing.count} pieces left out)` : ''}`);
  // a folder save is complete on disk and its parts are gone: nothing to save again from
  if (!folder) armSaveAgain(() => { save(result, fileName, type); state.saves++; }, result.size);
  state.saves = 1;
}

// "Save again" writes another full copy next to the first (and the segments stay on disk until
// this tab closes): for a big video that can fill the disk, so it takes a second tap to confirm.
function armSaveAgain(saveAgain, size) {
  const button = $('again');
  const idle = 'Save again';
  let armedUntil = 0;
  let timer = null;
  const reset = () => {
    armedUntil = 0;
    button.textContent = idle;
    $('warning').hidden = true;
  };
  reset();
  button.hidden = false;
  button.onclick = () => {
    clearTimeout(timer);
    if (Date.now() < armedUntil) {
      reset();
      saveAgain();
      return;
    }
    armedUntil = Date.now() + 4000;
    button.textContent = `Save another copy (${mb(size)})?`;
    $('warning').textContent = `Already saved to your downloads. Another copy needs ${mb(size)} more free space; tap again to save it.`;
    $('warning').hidden = false;
    timer = setTimeout(reset, 4000);
  };
}

main().catch(fail);
