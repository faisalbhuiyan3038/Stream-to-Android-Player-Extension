if (typeof browser === 'undefined') {
  globalThis.browser = chrome;
}

let streams = [];
let pageSubtitles = [];
let observer = null;
let debounceTimer = null;
const selectedVariants = new Map(); // stream.url -> chosen variant url
const seenResources = new Set();    // resource-timing URLs already reported
// Cheap pre-filter; the background applies the real stream / subtitle rules
const LIKELY_MEDIA_URL = /\.(m3u8?|mpd|mp4|ts|vtt|srt|ass|ssa)(\?|#|$)|manifest|playlist|master\.json|urlset|\/video\/|\/media\/|\/stream\//i;
const defaultSettings = {
  showCopyIcon: true,
  showPlayIcon: true,
  showDownloadIcon: true,
  defaultTapAction: 'default',
  androidPlayer: 'auto',
  buttonVisibility: 'always', // 'always' | 'fade' (translucent when idle) | 'never'
  enabled: true,
  whitelist: [],
  blacklist: []
};
let extSettings = { ...defaultSettings };
let extPlatform = 'win';

// Clear streams when page unloads
window.addEventListener('beforeunload', () => {
  streams = [];
  if (observer) { observer.disconnect(); observer = null; }
  if (debounceTimer) clearTimeout(debounceTimer);
  const menu = document.getElementById('video-handler-menu');
  const button = document.getElementById('video-handler-button');
  if (menu) menu.remove();
  if (button) button.remove();
});

function createStreamMenu() {
  const menu = document.createElement('div');
  menu.id = 'video-handler-menu';
  menu.classList.add('stream-ui-theme');
  menu.style.display = 'none';
  document.body.appendChild(menu);
  return menu;
}

function shareUrl(url, name) {
  if (extPlatform === 'android') {
    const sub = pageSubtitles[0] && pageSubtitles[0].url;
    StreamShared.shareToAndroid(window, url, name, extSettings.androidPlayer, sub);
  } else {
    navigator.clipboard.writeText(url).catch(() => {});
  }
}

// The URL to act on: the variant picked in the row's quality selector, else the stream itself.
function effectiveUrl(stream) {
  return selectedVariants.get(stream.url) || stream.url;
}

function updateMenu() {
  const menu = document.getElementById('video-handler-menu') || createStreamMenu();
  menu.replaceChildren();
  const sorted = StreamShared.sortStreamsByQuality(streams);
  const primary = sorted.filter(stream => !StreamShared.isSecondaryStream(stream));
  const secondary = sorted.filter(StreamShared.isSecondaryStream);

  const runBackground = async (type, stream) => {
    const response = await browser.runtime.sendMessage({
      type,
      url: effectiveUrl(stream),
      streamUrl: stream.url
    });
    return !!(response && response.success !== false);
  };
  const renderCard = (stream, best) => {
    const actionUrl = () => StreamShared.resolveActionUrl(effectiveUrl(stream), stream).url;
    const handleAction = async action => {
      if (action === 'copy') {
        await navigator.clipboard.writeText(actionUrl());
        return true;
      }
      if (action === 'browser') return runBackground('openWebPlayer', stream);
      if (action === 'external') return runBackground('openExternalPlayer', stream);
      if (action === 'download') return runBackground('downloadStream', stream);
      shareUrl(actionUrl(), stream.title || stream.displayName || stream.name || '');
      return true;
    };
    const defaultAction = () => {
      let action = extSettings.defaultTapAction || 'default';
      if (action === 'default') action = extPlatform === 'android' ? 'share' : 'copy';
      return handleAction(action);
    };
    const actions = [{
      icon: extPlatform === 'android' ? 'share' : 'external',
      className: 'v-action-share',
      title: extPlatform === 'android' ? 'Share' : 'Open in External Player',
      onClick: () => handleAction(extPlatform === 'android' ? 'share' : 'external')
    }];
    if (extSettings.showCopyIcon !== false) actions.push({
      icon: 'copy', className: 'v-action-copy', title: 'Copy URL', onClick: () => handleAction('copy')
    });
    if (extSettings.showPlayIcon !== false) actions.push({
      icon: 'play', className: 'v-action-play', title: 'Play in Browser', onClick: () => handleAction('browser')
    });
    if (extSettings.showDownloadIcon) actions.push({
      icon: 'download', className: 'v-action-download', title: 'Download as MP4', onClick: () => handleAction('download')
    });
    return StreamShared.createStreamCard(document, stream, {
      best,
      subtitles: pageSubtitles,
      selectedVariant: selectedVariants.get(stream.url),
      onVariantChange: url => url ? selectedVariants.set(stream.url, url) : selectedVariants.delete(stream.url),
      onCardClick: defaultAction,
      actions
    });
  };

  primary.forEach((stream, index) => menu.appendChild(renderCard(stream, index === 0)));
  if (secondary.length) {
    const details = document.createElement('details');
    details.className = 'secondary-streams';
    const summary = document.createElement('summary');
    summary.textContent = `Other / Segments (${secondary.length})`;
    details.appendChild(summary);
    const list = document.createElement('div');
    list.className = 'secondary-stream-list';
    secondary.forEach(stream => list.appendChild(renderCard(stream, false)));
    details.appendChild(list);
    menu.appendChild(details);
  }
}

function applyRuntimeState(response = {}) {
  extSettings = { ...defaultSettings, ...(response.settings || extSettings || {}) };
  extPlatform = response.platform || extPlatform;
}

// ─── Floating button: position, drag, visibility ─────────────────────────────

const BUTTON_SIZE = 48;
const BUTTON_MARGIN = 12;
const DEFAULT_BUTTON_POS = { side: 'right', yRatio: 1 }; // bottom-right corner
let buttonLayout = { global: { ...DEFAULT_BUTTON_POS }, sites: {} };
let lastDragEnd = 0;
let fadeTimer = null;

function sanitizePos(pos) {
  if (!pos || (pos.side !== 'left' && pos.side !== 'right') || typeof pos.yRatio !== 'number' || !isFinite(pos.yRatio)) {
    return null;
  }
  return { side: pos.side, yRatio: Math.min(1, Math.max(0, pos.yRatio)) };
}

function normalizeLayout(value) {
  const layout = { global: { ...DEFAULT_BUTTON_POS }, sites: {} };
  if (value) {
    layout.global = sanitizePos(value.global) || layout.global;
    for (const [host, pos] of Object.entries(value.sites || {})) {
      const clean = sanitizePos(pos);
      if (clean) layout.sites[host] = clean;
    }
  }
  return layout;
}

function currentButtonPos() {
  return buttonLayout.sites[location.hostname] || buttonLayout.global;
}

function viewportSize() {
  return {
    width: document.documentElement.clientWidth || window.innerWidth,
    height: window.innerHeight
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function safeInsets(element) {
  const styles = window.getComputedStyle(element);
  return {
    left: parseFloat(styles.getPropertyValue('--stream-safe-left')) || 0,
    right: parseFloat(styles.getPropertyValue('--stream-safe-right')) || 0
  };
}

// Places the button from the stored {side, yRatio}; independent of the window size.
function applyButtonPosition(button = document.getElementById('video-handler-button')) {
  if (!button) return;
  const { width, height } = viewportSize();
  const safe = safeInsets(button);
  const pos = currentButtonPos();
  const minLeft = safe.left + BUTTON_MARGIN;
  const maxLeft = width - BUTTON_SIZE - safe.right - BUTTON_MARGIN;
  const left = pos.side === 'left' ? minLeft : maxLeft;
  const top = clamp(pos.yRatio * (height - BUTTON_SIZE), BUTTON_MARGIN, height - BUTTON_SIZE - BUTTON_MARGIN);
  button.style.left = `${clamp(left, minLeft, maxLeft)}px`;
  button.style.top = `${top}px`;
  button.style.right = 'auto';
  button.style.bottom = 'auto';
  positionMenu();
}

// Opens the menu towards the side of the screen that has room, next to the button.
function positionMenu() {
  const button = document.getElementById('video-handler-button');
  const menu = document.getElementById('video-handler-menu');
  if (!button || !menu || menu.style.display === 'none') return;
  const { width, height } = viewportSize();
  const rect = button.getBoundingClientRect();
  const gap = 8;
  const verticalEdge = 8;
  const safe = safeInsets(menu);
  const edgeLeft = safe.left + BUTTON_MARGIN;
  const edgeRight = safe.right + BUTTON_MARGIN;
  const openUp = rect.top + rect.height / 2 > height / 2;
  const space = openUp ? rect.top - gap - verticalEdge : height - rect.bottom - gap - verticalEdge;
  menu.style.maxHeight = `${Math.max(120, Math.min(350, space))}px`;
  if (openUp) {
    menu.style.top = 'auto';
    menu.style.bottom = `${height - rect.top + gap}px`;
  } else {
    menu.style.bottom = 'auto';
    menu.style.top = `${rect.bottom + gap}px`;
  }
  if (rect.left + rect.width / 2 > width / 2) {
    menu.style.left = 'auto';
    menu.style.right = `${Math.max(edgeRight, width - rect.right)}px`;
  } else {
    menu.style.right = 'auto';
    menu.style.left = `${Math.max(edgeLeft, rect.left)}px`;
  }
}

function toggleMenu() {
  const menu = document.getElementById('video-handler-menu');
  if (!menu) return;
  const opening = menu.style.display === 'none';
  menu.style.display = opening ? 'block' : 'none';
  const button = document.getElementById('video-handler-button');
  if (button) button.setAttribute('aria-expanded', String(opening));
  if (opening) positionMenu();
  wakeButton();
}

// "Fade when idle": the button becomes translucent after a few seconds, unless the menu is open.
function wakeButton() {
  const button = document.getElementById('video-handler-button');
  if (!button) return;
  button.classList.remove('v-faded');
  clearTimeout(fadeTimer);
  if (extSettings.buttonVisibility !== 'fade') return;
  fadeTimer = setTimeout(() => {
    const menu = document.getElementById('video-handler-menu');
    if (menu && menu.style.display !== 'none') {
      wakeButton();
      return;
    }
    button.classList.add('v-faded');
  }, 3000);
}

// Shown only while there are streams, the user did not choose "hidden", and no
// element (usually a video) is in fullscreen.
// The extension switched off, or this site turned off from the popup (same rules as the background)
function siteDisabled() {
  if (extSettings.enabled === false) return true;
  const host = location.hostname;
  if (!host) return false;
  if (StreamShared.matchesDomainList(host, extSettings.whitelist || [])) return false;
  return StreamShared.matchesDomainList(host, extSettings.blacklist || []);
}

function updateButtonVisibility() {
  const button = document.getElementById('video-handler-button');
  if (!button) return;
  const hidden = streams.length === 0 || extSettings.buttonVisibility === 'never' || !!document.fullscreenElement || siteDisabled();
  button.style.display = hidden ? 'none' : 'flex';
  if (hidden) {
    const menu = document.getElementById('video-handler-menu');
    if (menu) menu.style.display = 'none';
    button.setAttribute('aria-expanded', 'false');
  } else {
    applyButtonPosition(button);
    wakeButton();
  }
}

function saveButtonPosition(pos) {
  buttonLayout.sites[location.hostname] = pos;
  browser.storage.local.set({ buttonLayout }).catch(() => {});
}

// Mouse: drag after a few pixels of movement. Touch: long-press first, so a
// normal tap still opens the menu.
function setupButtonDrag(button) {
  const THRESHOLD = 6;
  const LONG_PRESS_MS = 350;
  let drag = null;

  const startDragging = () => {
    drag.active = true;
    button.classList.add('v-dragging');
    const menu = document.getElementById('video-handler-menu');
    if (menu) menu.style.display = 'none';
    button.setAttribute('aria-expanded', 'false');
    if (navigator.vibrate && drag.type === 'touch') navigator.vibrate(15);
  };

  button.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = button.getBoundingClientRect();
    drag = { id: e.pointerId, startX: e.clientX, startY: e.clientY, left: rect.left, top: rect.top, active: false, type: e.pointerType, timer: null };
    if (e.pointerType === 'touch') {
      drag.timer = setTimeout(() => { if (drag && !drag.active) startDragging(); }, LONG_PRESS_MS);
    }
    try { button.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
  });

  button.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.active) {
      if (Math.hypot(dx, dy) < THRESHOLD) return;
      if (drag.type === 'touch') { // moved before the long-press: not a drag
        clearTimeout(drag.timer);
        drag = null;
        return;
      }
      startDragging();
    }
    const { width, height } = viewportSize();
    const safe = safeInsets(button);
    button.style.left = `${clamp(drag.left + dx, safe.left + BUTTON_MARGIN, width - BUTTON_SIZE - safe.right - BUTTON_MARGIN)}px`;
    button.style.top = `${clamp(drag.top + dy, 0, height - BUTTON_SIZE)}px`;
    button.style.right = 'auto';
    button.style.bottom = 'auto';
    e.preventDefault();
  });

  const finish = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    clearTimeout(drag.timer);
    const wasDragging = drag.active;
    drag = null;
    button.classList.remove('v-dragging');
    try { button.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
    if (!wasDragging) return;
    lastDragEnd = Date.now();
    // Snap to the nearest side edge; keep the vertical position as a ratio
    const { width, height } = viewportSize();
    const rect = button.getBoundingClientRect();
    const pos = {
      side: rect.left + rect.width / 2 < width / 2 ? 'left' : 'right',
      yRatio: clamp(rect.top / Math.max(1, height - BUTTON_SIZE), 0, 1)
    };
    saveButtonPosition(pos);
    applyButtonPosition(button);
  };
  button.addEventListener('pointerup', finish);
  button.addEventListener('pointercancel', finish);
}

function createFloatingButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'video-handler-button';
  button.classList.add('stream-ui-theme');
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 10 6-10 6z"/></svg>';
  button.style.display = 'none';
  button.setAttribute('aria-label', 'Detected streams (drag to move)');
  button.setAttribute('aria-expanded', 'false');
  document.body.appendChild(button);
  applyButtonPosition(button);
  setupButtonDrag(button);

  let lastClickTime = 0;
  button.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() - lastDragEnd < 150) return; // the click that ends a drag
    const now = Date.now();
    if (now - lastClickTime < 300) return; // Prevent double-fire on touch devices
    lastClickTime = now;
    toggleMenu();
  });
  button.addEventListener('pointerenter', wakeButton);
  button.addEventListener('focus', wakeButton);

  return button;
}

browser.storage.local.get('buttonLayout').then(result => {
  buttonLayout = normalizeLayout(result.buttonLayout);
  applyButtonPosition();
}).catch(() => {});
window.addEventListener('resize', () => applyButtonPosition());
document.addEventListener('fullscreenchange', updateButtonVisibility);

// ─── MutationObserver for dynamic video elements ──────────────────────────────

function setupVideoObserver() {
  if (observer) return; // Already watching

  const callback = () => {
    // Debounce: wait 1s after last mutation before scanning
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const sources = [];
      const tracks = [];
      document.querySelectorAll('video').forEach(video => {
        if (video.src && video.src.startsWith('http')) {
          sources.push({ url: video.src, duration: video.duration });
        }
        video.querySelectorAll('source').forEach(source => {
          if (source.src && source.src.startsWith('http')) {
            sources.push({ url: source.src, duration: video.duration });
          }
        });
        video.querySelectorAll('track').forEach(track => {
          if (track.src && track.src.startsWith('http')) {
            tracks.push({ url: track.src, label: track.label || '', lang: track.srclang || '' });
          }
        });
      });
      document.querySelectorAll('[data-source]').forEach(el => {
        const src = el.getAttribute('data-source');
        if (src && src.startsWith('http')) {
          sources.push({ url: src, duration: null });
        }
      });

      // Safety net for requests the background missed (extension still starting,
      // restored tabs): re-read the page's resource timing entries.
      const resources = [];
      for (const entry of performance.getEntriesByType('resource')) {
        if (seenResources.has(entry.name) || !LIKELY_MEDIA_URL.test(entry.name)) continue;
        // responseStatus (newer browsers) is 0 when it is hidden from us; only real errors are skipped
        if (entry.responseStatus >= 400) continue;
        seenResources.add(entry.name);
        resources.push(entry.name);
      }

      if (sources.length > 0 || tracks.length > 0 || resources.length > 0) {
        browser.runtime.sendMessage({
          type: 'videoSourcesFound',
          sources: sources,
          tracks: tracks,
          resources: resources
        }).catch(() => {});
      }
    }, 1000);
  };

  observer = new MutationObserver(callback);
  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  // Initial scan
  callback();
}

// ─── Message listener ─────────────────────────────────────────────────────────

function showStreams(newStreams, newSubtitles) {
  streams = newStreams;
  pageSubtitles = newSubtitles || [];
  const render = () => {
    if (!document.getElementById('video-handler-button')) createFloatingButton();
    updateMenu();
    updateButtonVisibility();
  };
  browser.runtime.sendMessage({ type: 'getSettings' }).then(res => {
    if (res) {
      applyRuntimeState(res);
    }
    render();
  }).catch(render);
}

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "streamDetected") {
    showStreams(message.streams, message.subtitles);
  } else if (message.type === "streamsCleared") {
    streams = [];
    pageSubtitles = [];
    selectedVariants.clear();
    const menu = document.getElementById('video-handler-menu');
    if (menu) {
      menu.style.display = 'none';
      menu.replaceChildren();
    }
    updateButtonVisibility();
  }
});

// This script can finish loading after the background already pushed its
// "streamDetected" message (slow first load, back/forward cache), in which case
// that push is lost. Pull the current list once so the button still appears.
function requestInitialStreams() {
  browser.runtime.sendMessage({ type: 'getStreams', docUrl: location.href }).then(res => {
    if (res && res.streams && res.streams.length > 0 && streams.length === 0) {
      showStreams(res.streams, res.subtitles);
    }
  }).catch(() => {});
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings) {
    applyRuntimeState({ settings: changes.settings.newValue });
    const menu = document.getElementById('video-handler-menu');
    if (menu) {
      updateMenu();
    }
    updateButtonVisibility();
  }
  if (changes.buttonLayout) {
    // Changed from the popup (corner choice / reset) or from another tab of this site
    buttonLayout = normalizeLayout(changes.buttonLayout.newValue);
    applyButtonPosition();
  }
});

// Settings changed while this tab was in the background, restored from the back/forward cache,
// or a change event that never arrived (phone popups): read them again when the tab is shown.
function refreshSettings() {
  browser.storage.local.get('settings').then(r => {
    if (!r || !r.settings) return;
    applyRuntimeState({ settings: r.settings });
    if (document.getElementById('video-handler-menu')) updateMenu();
    updateButtonVisibility();
  }).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshSettings(); });
window.addEventListener('pageshow', e => { if (e.persisted) refreshSettings(); });

// Start observing when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupVideoObserver);
} else {
  setupVideoObserver();
}
requestInitialStreams();
