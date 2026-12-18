// popup.js
if (typeof browser === 'undefined') {
  globalThis.browser = chrome;
}

const defaults = {
  enabled: true,
  cleanNames: true,
  maxStreams: 50,
  whitelist: [],
  blacklist: [],
  showCopyIcon: true,
  showPlayIcon: true,
  showDownloadIcon: true,
  defaultTapAction: 'default',
  webPlayerEngine: 'vidstack',
  desktopExternalMethod: 'native',
  desktopProtocol: 'vlc://',
  protocolUrlFormat: 'encoded',
  buttonVisibility: 'always',
  externalPlayerPath: '',
  nativeArgsTemplate: '',
  downloadDir: '',
  forwardCookies: false,
  androidPlayer: 'auto',
  vlcHttpPassword: '',
  customPatterns: '',
  openStreamLinks: false,
  openMp4Links: false,
  webAudioFx: false,
  fastBuffering: true,
  fastBufferingParallel: 4,
  bufferAheadSeconds: 0,
  cacheWholeVideo: true,
  cacheLimitGB: 0,
  downloadMethod: 'browser',
  askWhereToSave: false,
  downloadDoneNotification: true,
  smartNaming: false,
  maxConcurrentDownloads: 3,
  downloadEngine: 'auto',
  preferredResolution: 'best',
  preferredAudioLanguage: 'browser',
  audioContainerPreference: 'best',
  liveRecordingContainerPreference: 'mkv',
  extendDetection: true,
  minFileSizeKB: 200
};

let currentDomain = '';

// ─── Init ─────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('version').textContent = `v${browser.runtime.getManifest().version}`;
  initTabs();
  // Load settings and platform directly to avoid background script wake-up race conditions
  const storageResult = await browser.storage.local.get('settings');
  const settings = { ...defaults, ...(storageResult.settings || {}) };
  
  let platform = 'win';
  try {
    const info = await browser.runtime.getPlatformInfo();
    platform = info.os;
  } catch (e) {
    // fallback to default
  }
  // Shows the .android-only or .desktop-only rows and tabs (popup.css)
  document.body.classList.add(platform === 'android' ? 'is-android' : 'is-desktop');

  // Populate UI
  document.getElementById('toggle-enabled').checked = settings.enabled;
  document.getElementById('toggle-clean-names').checked = settings.cleanNames;
  document.getElementById('max-streams').value = settings.maxStreams;
  document.getElementById('max-streams-value').textContent = settings.maxStreams;
  document.getElementById('whitelist').value = (settings.whitelist || []).join('\n');
  document.getElementById('blacklist').value = (settings.blacklist || []).join('\n');
  document.getElementById('custom-patterns').value = settings.customPatterns || '';
  document.getElementById('toggle-open-stream-links').checked = !!settings.openStreamLinks;
  document.getElementById('toggle-open-mp4-links').checked = !!settings.openMp4Links;
  document.getElementById('toggle-web-audio').checked = !!settings.webAudioFx;
  document.getElementById('toggle-open-stream-links').addEventListener('change', e => saveSettings({ openStreamLinks: e.target.checked }));
  document.getElementById('toggle-open-mp4-links').addEventListener('change', e => saveSettings({ openMp4Links: e.target.checked }));
  document.getElementById('toggle-web-audio').addEventListener('change', e => saveSettings({ webAudioFx: e.target.checked }));
  const cacheToggle = document.getElementById('toggle-cache-whole-video');
  const cacheOptions = document.getElementById('cache-options');
  cacheToggle.checked = settings.cacheWholeVideo !== false;
  cacheOptions.style.display = cacheToggle.checked ? '' : 'none';
  document.getElementById('cache-limit').value = String(settings.cacheLimitGB || 0);
  cacheToggle.addEventListener('change', e => {
    cacheOptions.style.display = e.target.checked ? '' : 'none';
    saveSettings({ cacheWholeVideo: e.target.checked });
  });
  document.getElementById('cache-limit').addEventListener('change', e => saveSettings({ cacheLimitGB: parseInt(e.target.value, 10) }));
  // Parallel downloads and buffer ahead are always shown: whole-video loading uses them too
  const fastToggle = document.getElementById('toggle-fast-buffering');
  fastToggle.checked = settings.fastBuffering !== false;
  document.getElementById('fast-buffering-parallel').value = String(settings.fastBufferingParallel || 4);
  document.getElementById('buffer-ahead').value = String(settings.bufferAheadSeconds || 0);
  fastToggle.addEventListener('change', e => saveSettings({ fastBuffering: e.target.checked }));
  document.getElementById('fast-buffering-parallel').addEventListener('change', e => saveSettings({ fastBufferingParallel: parseInt(e.target.value, 10) }));
  document.getElementById('buffer-ahead').addEventListener('change', e => saveSettings({ bufferAheadSeconds: parseInt(e.target.value, 10) }));

  // Floating button controls (all platforms)
  document.getElementById('button-visibility').value = settings.buttonVisibility;
  document.getElementById('button-visibility').addEventListener('change', e => saveSettings({ buttonVisibility: e.target.value }));
  await initButtonPositionControls();

  document.getElementById('toggle-ask-save').checked = !!settings.askWhereToSave;
  document.getElementById('toggle-ask-save').addEventListener('change', e => saveSettings({ askWhereToSave: e.target.checked }));
  document.getElementById('toggle-done-notify').checked = settings.downloadDoneNotification !== false;
  document.getElementById('toggle-done-notify').addEventListener('change', e => saveSettings({ downloadDoneNotification: e.target.checked }));
  document.getElementById('toggle-smart-naming').checked = !!settings.smartNaming;
  document.getElementById('toggle-smart-naming').addEventListener('change', e => saveSettings({ smartNaming: e.target.checked }));
  // Opens the selected player, which shows a file picker (the popup would close with the dialog)
  document.getElementById('play-local-file').addEventListener('click', async () => {
    await browser.runtime.sendMessage({ type: 'openLocalPlayer' }).catch(() => null);
    window.close();
  });
  document.getElementById('edit-naming-rules').addEventListener('click', () => {
    browser.tabs.create({ url: browser.runtime.getURL('smart-naming/smart-naming.html') });
    window.close();
  });
  // Download tab: the features from vid-downloader
  const bindSelect = (id, key, toValue = v => v) => {
    const el = document.getElementById(id);
    el.value = String(settings[key]);
    if (el.value !== String(settings[key])) el.value = el.options[0].value;
    el.addEventListener('change', e => saveSettings({ [key]: toValue(e.target.value) }));
  };
  bindSelect('download-engine', 'downloadEngine');
  bindSelect('max-downloads', 'maxConcurrentDownloads', Number);
  bindSelect('preferred-resolution', 'preferredResolution');
  bindSelect('preferred-audio-language', 'preferredAudioLanguage');
  bindSelect('audio-container', 'audioContainerPreference');
  bindSelect('live-container', 'liveRecordingContainerPreference');
  bindSelect('min-file-size', 'minFileSizeKB', Number);
  document.getElementById('toggle-extend-detection').checked = settings.extendDetection !== false;
  document.getElementById('toggle-extend-detection').addEventListener('change', e => saveSettings({ extendDetection: e.target.checked }));

  if (platform === 'android') {
    document.getElementById('android-player').value = settings.androidPlayer;
    document.getElementById('android-default-action').value = settings.defaultTapAction;
    document.getElementById('android-player').addEventListener('change', e => saveSettings({ androidPlayer: e.target.value }));
    document.getElementById('android-default-action').addEventListener('change', e => saveSettings({ defaultTapAction: e.target.value }));
    document.getElementById('android-web-player-engine').value = settings.webPlayerEngine;
    document.getElementById('android-web-player-engine').addEventListener('change', e => saveSettings({ webPlayerEngine: e.target.value }));
    document.getElementById('android-download-icon').checked = settings.showDownloadIcon;
    document.getElementById('android-download-icon').addEventListener('change', e => saveSettings({ showDownloadIcon: e.target.checked }));
  }

  if (platform !== 'android') {
    document.getElementById('toggle-copy-icon').checked = settings.showCopyIcon;
    document.getElementById('toggle-play-icon').checked = settings.showPlayIcon;
    document.getElementById('toggle-download-icon').checked = settings.showDownloadIcon;
    document.getElementById('toggle-forward-cookies').checked = settings.forwardCookies;
    document.getElementById('native-args-template').value = settings.nativeArgsTemplate;
    document.getElementById('download-dir').value = settings.downloadDir;
    document.getElementById('default-action').value = settings.defaultTapAction;
    document.getElementById('web-player-engine').value = settings.webPlayerEngine;
    document.getElementById('external-method').value = settings.desktopExternalMethod;
    document.getElementById('desktop-protocol').value = settings.desktopProtocol;
    document.getElementById('protocol-format').value = settings.protocolUrlFormat;
    document.getElementById('protocol-format').addEventListener('change', e => saveSettings({ protocolUrlFormat: e.target.value }));
    document.getElementById('external-player-path').value = settings.externalPlayerPath;
    document.getElementById('vlc-http-password').value = settings.vlcHttpPassword;

    const checkNativePermission = async () => {
      try {
        const hasPermission = await browser.permissions.contains({ permissions: ['nativeMessaging'] });
        const warningEl = document.getElementById('native-permission-warning');
        if (warningEl) {
          warningEl.style.display = hasPermission ? 'none' : 'block';
        }
        return hasPermission;
      } catch (e) {
        console.error('Error checking nativeMessaging permission:', e);
        return false;
      }
    };

    const requestNativePermission = async () => {
      try {
        const granted = await browser.permissions.request({ permissions: ['nativeMessaging'] });
        await checkNativePermission();
        return granted;
      } catch (e) {
        console.error('Error requesting nativeMessaging permission:', e);
        return false;
      }
    };

    const updateMethodVisibility = () => {
      const val = document.getElementById('external-method').value;
      document.getElementById('protocol-settings').style.display = val === 'protocol' ? 'flex' : 'none';
      document.getElementById('native-settings').style.display = val === 'native' ? 'flex' : 'none';
      document.getElementById('vlc-http-settings').style.display = val === 'vlc_http' ? 'flex' : 'none';
      if (val === 'native') {
        checkNativePermission();
      }
    };
    updateMethodVisibility();
    
    document.getElementById('external-method').addEventListener('change', async (e) => {
      const val = e.target.value;
      updateMethodVisibility();
      
      // Save immediately in case the permission prompt closes the popup
      saveSettings({ desktopExternalMethod: val });
      
      if (val === 'native') {
        const granted = await requestNativePermission();
        if (!granted) {
          alert('Native Messaging permission is required to use this option. Reverting to Protocol Handler.');
          document.getElementById('external-method').value = 'protocol';
          updateMethodVisibility();
          saveSettings({ desktopExternalMethod: 'protocol' });
          return;
        }
      }
    });

    document.getElementById('grant-native-permission').addEventListener('click', async () => {
      const granted = await requestNativePermission();
      if (granted) {
        alert('Permission granted successfully!');
      } else {
        alert('Permission was not granted.');
      }
    });
    
    document.getElementById('toggle-copy-icon').addEventListener('change', e => saveSettings({ showCopyIcon: e.target.checked }));
    document.getElementById('toggle-play-icon').addEventListener('change', e => saveSettings({ showPlayIcon: e.target.checked }));
    document.getElementById('toggle-download-icon').addEventListener('change', e => saveSettings({ showDownloadIcon: e.target.checked }));

    document.getElementById('download-method').value = settings.downloadMethod || 'browser';
    document.getElementById('download-method').addEventListener('change', e => saveSettings({ downloadMethod: e.target.value }));
    document.getElementById('toggle-forward-cookies').addEventListener('change', e => saveSettings({ forwardCookies: e.target.checked }));
    document.getElementById('native-args-template').addEventListener('change', e => saveSettings({ nativeArgsTemplate: e.target.value }));
    document.getElementById('download-dir').addEventListener('change', e => saveSettings({ downloadDir: e.target.value }));
    document.getElementById('test-native').addEventListener('click', async () => {
      const out = document.getElementById('native-test-result');
      out.textContent = 'Testing…';
      const granted = await checkNativePermission();
      if (!granted) {
        out.textContent = 'Grant the Native Messaging permission first.';
        return;
      }
      const res = await browser.runtime.sendMessage({ type: 'nativePing' }).catch(e => ({ success: false, error: e.message }));
      if (res && res.success) {
        const tools = [res.response.ytdlp ? 'yt-dlp' : null, res.response.ffmpeg ? 'ffmpeg' : null].filter(Boolean);
        out.textContent = `Host v${res.response.version} OK (${res.response.os}). Download tools: ${tools.join(', ') || 'none found'}.`;
      } else {
        out.textContent = `Failed: ${res && res.error}`;
      }
    });
    document.getElementById('default-action').addEventListener('change', e => saveSettings({ defaultTapAction: e.target.value }));
    document.getElementById('web-player-engine').addEventListener('change', e => saveSettings({ webPlayerEngine: e.target.value }));
    document.getElementById('desktop-protocol').addEventListener('change', e => saveSettings({ desktopProtocol: e.target.value }));
    document.getElementById('external-player-path').addEventListener('change', e => saveSettings({ externalPlayerPath: e.target.value }));
    document.getElementById('vlc-http-password').addEventListener('change', e => saveSettings({ vlcHttpPassword: e.target.value }));
  }

  // Get current tab info
  try {
    // popup.html?tabId=N inspects another tab (used by the automated tests)
    const forcedTabId = parseInt(new URLSearchParams(location.search).get('tabId'), 10);
    const tabs = Number.isInteger(forcedTabId)
      ? [await browser.tabs.get(forcedTabId)]
      : await browser.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]) {
      const tab = tabs[0];
      const url = new URL(tab.url);
      currentDomain = url.hostname;
      document.getElementById('current-domain').textContent = currentDomain;

      // Check if current domain is blacklisted
      const isBlacklisted = StreamShared.matchesDomainList(currentDomain, settings.blacklist) &&
        !StreamShared.matchesDomainList(currentDomain, settings.whitelist);
      document.getElementById('toggle-site').checked = !isBlacklisted;

      // Get stream count for this tab
      const response = await browser.runtime.sendMessage({
        type: 'getStreamCount',
        tabId: tab.id
      });
      if (response?.count !== undefined) {
        const countEl = document.getElementById('stream-count');
        countEl.textContent = `${response.count} stream${response.count !== 1 ? 's' : ''}`;
      }
      await renderStreamList(tab.id, settings, platform);
    }
  } catch (e) {
    document.getElementById('current-domain').textContent = 'N/A';
  }

  // ─── Event listeners ───────────────────────────────────────────────────────

  // Master toggle
  document.getElementById('toggle-enabled').addEventListener('change', (e) => {
    saveSettings({ enabled: e.target.checked });
  });

  // Clean names toggle
  document.getElementById('toggle-clean-names').addEventListener('change', (e) => {
    saveSettings({ cleanNames: e.target.checked });
  });

  // Max streams slider
  const slider = document.getElementById('max-streams');
  slider.addEventListener('input', (e) => {
    document.getElementById('max-streams-value').textContent = e.target.value;
  });
  slider.addEventListener('change', (e) => {
    saveSettings({ maxStreams: parseInt(e.target.value, 10) });
  });

  // Site toggle — adds/removes from blacklist
  document.getElementById('toggle-site').addEventListener('change', async (e) => {
    if (!currentDomain) return;

    const result = await browser.storage.local.get('settings');
    const settings = { ...defaults, ...(result.settings || {}) };
    let blacklist = settings.blacklist || [];

    if (e.target.checked) {
      // Remove every positive rule that blocks this host (e.g. "example.com" for www.example.com)
      blacklist = blacklist.filter(d => {
        const rule = StreamShared.parseDomainRule(d);
        return !rule || rule.negate || !StreamShared.matchesDomainRule(currentDomain, rule);
      });
    } else {
      // Add to blacklist
      if (!blacklist.includes(currentDomain)) {
        blacklist.push(currentDomain);
      }
    }

    saveSettings({ blacklist });
    // Update blacklist textarea to stay in sync
    document.getElementById('blacklist').value = blacklist.join('\n');
  });

  // Live validation of the lists and the custom patterns
  const showListErrors = () => {
    const errors = [
      ...StreamShared.validateDomainList(parseDomainList(document.getElementById('whitelist').value)).map(e => 'Whitelist: ' + e),
      ...StreamShared.validateDomainList(parseDomainList(document.getElementById('blacklist').value)).map(e => 'Blacklist: ' + e)
    ];
    const el = document.getElementById('domain-list-error');
    el.textContent = errors.join('\n');
    el.style.display = errors.length ? 'block' : 'none';
    return errors.length === 0;
  };
  const showPatternStatus = () => {
    const { rules, errors } = StreamShared.parseCustomPatterns(document.getElementById('custom-patterns').value);
    const el = document.getElementById('custom-patterns-status');
    if (errors.length) {
      el.textContent = errors.map(e => `Line ${e.line}: ${e.message}`).join('\n');
      el.classList.remove('ok');
      el.style.display = 'block';
    } else if (rules.length) {
      el.textContent = `${rules.length} pattern${rules.length === 1 ? '' : 's'} OK`;
      el.classList.add('ok');
      el.style.display = 'block';
    } else {
      el.style.display = 'none';
    }
    return errors.length === 0;
  };
  for (const id of ['whitelist', 'blacklist']) document.getElementById(id).addEventListener('input', showListErrors);
  document.getElementById('custom-patterns').addEventListener('input', showPatternStatus);
  showPatternStatus();

  // Save lists button (invalid lines are reported and skipped, the rest is saved)
  document.getElementById('save-lists').addEventListener('click', () => {
    const whitelist = parseDomainList(document.getElementById('whitelist').value);
    const blacklist = parseDomainList(document.getElementById('blacklist').value);
    const customPatterns = document.getElementById('custom-patterns').value;
    const listsOk = showListErrors();
    const patternsOk = showPatternStatus();
    saveSettings({ whitelist, blacklist, customPatterns });

    // Visual feedback
    const btn = document.getElementById('save-lists');
    btn.textContent = listsOk && patternsOk ? '✓ Saved' : '✓ Saved (see errors)';
    btn.classList.add('saved');
    setTimeout(() => {
      btn.textContent = 'Save Lists & Patterns';
      btn.classList.remove('saved');
    }, 1500);
  });
});

// ─── Floating button position ────────────────────────────────────────────────
// content.js owns the format: { global: {side, yRatio}, sites: { host: {side, yRatio} } }

const CORNERS = {
  'bottom-right': { side: 'right', yRatio: 1 },
  'bottom-left': { side: 'left', yRatio: 1 },
  'top-right': { side: 'right', yRatio: 0 },
  'top-left': { side: 'left', yRatio: 0 }
};

function cornerName(layout) {
  if (!layout) return 'bottom-right';
  if (layout.sites && Object.keys(layout.sites).length > 0) return 'custom';
  const g = layout.global;
  if (!g) return 'bottom-right';
  return Object.keys(CORNERS).find(name => CORNERS[name].side === g.side && CORNERS[name].yRatio === g.yRatio) || 'custom';
}

async function initButtonPositionControls() {
  const select = document.getElementById('button-corner');
  const stored = await browser.storage.local.get('buttonLayout');
  select.value = cornerName(stored.buttonLayout);

  select.addEventListener('change', async () => {
    const pos = CORNERS[select.value];
    if (!pos) return;
    await browser.storage.local.set({ buttonLayout: { global: { ...pos }, sites: {} } });
  });

  document.getElementById('reset-button-position').addEventListener('click', async () => {
    await browser.storage.local.set({ buttonLayout: { global: { ...CORNERS['bottom-right'] }, sites: {} } });
    select.value = 'bottom-right';
  });
}

// ─── Stream list for the current tab ─────────────────────────────────────────

function sortStreamsByQuality(items) {
  const resolutionOf = item => {
    const quality = String(item.quality || '');
    const labelHeight = label => {
      const text = String(label || '').toLowerCase();
      if (/\b8k\b/.test(text)) return 4320;
      if (/\b4k\b/.test(text)) return 2160;
      const match = /(\d{3,4})\s*p\b/i.exec(text);
      return match ? Number(match[1]) : 0;
    };
    return Math.max(labelHeight(quality), ...(item.variants || []).map(v => Number(v.height) || labelHeight(v.label)));
  };
  const bitrateOf = item => Math.max(
    Number(item.bitrate) || 0,
    Number(item.bandwidth) || 0,
    ...((item.variants || []).map(v => Number(v.bandwidth) || 0))
  );
  const hasDuration = item => Number.isFinite(Number(item.duration)) && Number(item.duration) > 0;
  const typePriority = item => ({ m3u8: 3, mpd: 3, mp4: 2, video: 2, audio: 1, ts: 0 }[item.type] || 0);

  return [...items].sort((a, b) =>
    resolutionOf(b) - resolutionOf(a) ||
    bitrateOf(b) - bitrateOf(a) ||
    (Number(b.size) || 0) - (Number(a.size) || 0) ||
    (Number(hasDuration(b)) - Number(hasDuration(a))) ||
    typePriority(b) - typePriority(a)
  );
}

function isSecondaryStream(stream) {
  const url = String(stream.url || '').split(/[?#]/, 1)[0].toLowerCase();
  const extension = /\.([a-z0-9]+)$/.exec(url)?.[1] || '';
  if (['audio', 'ts'].includes(stream.type)) return true;
  if (['m4s', 'aac', 'vtt', 'srt', 'ass', 'ssa', 'ttml', 'sub'].includes(extension)) return true;
  const file = url.split('/').pop() || '';
  const opaqueName = /^(?:[a-f0-9]{24,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\.[a-z0-9]+)?$/i.test(file);
  return opaqueName && !stream.quality && !stream.duration && !stream.size && !(stream.variants || []).length;
}

async function renderStreamList(tabId, settings, platform) {
  const list = document.getElementById('stream-list');
  const otherList = document.getElementById('other-streams');
  list.replaceChildren();
  otherList.replaceChildren();
  const res = await browser.runtime.sendMessage({ type: 'getStreams', tabId }).catch(() => null);
  const streams = (res && res.streams) || [];
  const subtitles = (res && res.subtitles) || [];
  if (streams.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'stream-empty';
    empty.textContent = 'No streams detected on this page yet.';
    list.appendChild(empty);
    return;
  }

  const isAndroid = platform === 'android';
  const chosen = new Map(); // stream.url -> variant url
  const sorted = sortStreamsByQuality(streams);
  const primaryStreams = sorted.filter(stream => !isSecondaryStream(stream));
  const secondaryStreams = sorted.filter(isSecondaryStream);

  const renderStream = (stream, isBest) => {
    const row = document.createElement('div');
    row.className = 'stream-row';
    if (isBest) row.classList.add('is-best');

    const info = document.createElement('div');
    info.className = 'stream-row-info';
    if (isBest) {
      const best = document.createElement('span');
      best.className = 'badge best';
      best.textContent = 'BEST';
      info.appendChild(best);
    }
    const name = document.createElement('span');
    name.className = 'stream-row-name';
    name.textContent = stream.displayName || stream.name;
    name.title = stream.url;
    info.appendChild(name);
    if (stream.title) {
      const sub = document.createElement('span');
      sub.className = 'stream-row-title';
      sub.textContent = stream.title;
      info.appendChild(sub);
    }

    const meta = document.createElement('div');
    meta.className = 'stream-row-meta';
    const addBadge = (cls, text) => {
      const b = document.createElement('span');
      b.className = `badge ${cls}`;
      b.textContent = text;
      meta.appendChild(b);
    };
    if (stream.quality) addBadge('quality', stream.quality);
    if (stream.duration) addBadge('duration', StreamShared.formatDuration(stream.duration));
    if (stream.size && !stream.duration) addBadge('duration', StreamShared.formatSize(stream.size));
    if (stream.drm || stream.encryption) addBadge('drm', stream.drm ? 'DRM' : 'AES');
    if (subtitles.length) addBadge('subs', `CC ${subtitles.length}`);
    if (stream.variants && stream.variants.length > 1) {
      const select = document.createElement('select');
      const auto = document.createElement('option');
      auto.value = '';
      auto.textContent = 'Auto';
      select.appendChild(auto);
      for (const v of stream.variants) {
        const o = document.createElement('option');
        o.value = v.url;
        o.textContent = v.label;
        select.appendChild(o);
      }
      select.onchange = () => select.value ? chosen.set(stream.url, select.value) : chosen.delete(stream.url);
      meta.appendChild(select);
    }
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'stream-row-actions';
    const effective = () => chosen.get(stream.url) || stream.url;
    // Copy/share: the master when the picked quality has no sound of its own (separate audio)
    const shareable = () => StreamShared.resolveActionUrl(effective(), stream).url;
    const addButton = (icon, title, handler) => {
      const btn = document.createElement('button');
      btn.className = 'row-btn';
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.innerHTML = STREAM_ACTION_ICONS[icon];
      btn.onclick = async () => {
        btn.disabled = true;
        btn.dataset.state = 'pending';
        const ok = await handler().catch(() => false);
        btn.dataset.state = ok ? 'success' : 'error';
        setTimeout(() => {
          btn.dataset.state = '';
          btn.disabled = false;
        }, 1200);
      };
      actions.appendChild(btn);
    };
    const viaBackground = type => async () => {
      const r = await browser.runtime.sendMessage({ type, tabId, url: effective(), streamUrl: stream.url });
      return !!(r && r.success !== false);
    };

    if (isAndroid) {
      addButton('share', 'Share / open in player', async () => {
        StreamShared.shareToAndroid(window, shareable(),stream.title || stream.displayName || stream.name, settings.androidPlayer, subtitles[0] && subtitles[0].url);
        return true;
      });
    } else {
      addButton('external', 'Open in External Player', viaBackground('openExternalPlayer'));
    }
    addButton('copy', 'Copy URL', async () => { await navigator.clipboard.writeText(shareable()); return true; });
    addButton('play', 'Play in Browser', viaBackground('openWebPlayer'));
    if (settings.showDownloadIcon) {
      addButton('download', 'Download as MP4', viaBackground('downloadStream'));
    }

    row.appendChild(info);
    row.appendChild(actions);
    return row;
  };

  for (let i = 0; i < primaryStreams.length; i++) {
    list.appendChild(renderStream(primaryStreams[i], i === 0));
  }
  if (!primaryStreams.length) {
    const empty = document.createElement('div');
    empty.className = 'stream-empty';
    empty.textContent = 'No video streams detected on this page yet.';
    list.appendChild(empty);
  }
  if (secondaryStreams.length) {
    const details = document.createElement('details');
    details.className = 'secondary-streams';
    const summary = document.createElement('summary');
    summary.textContent = `Other / Segments (${secondaryStreams.length})`;
    details.appendChild(summary);
    const secondaryList = document.createElement('div');
    secondaryList.className = 'stream-list secondary-stream-list';
    for (const stream of secondaryStreams) secondaryList.appendChild(renderStream(stream, false));
    details.appendChild(secondaryList);
    otherList.appendChild(details);
  }
}

const STREAM_ACTION_ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 10 6-10 6z"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 17v3h14v-3"/></svg>',
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>',
  external: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="13" rx="2"/><path d="M8 21h8m-4-3v3"/></svg>'
};

// ─── Tabs ─────────────────────────────────────────────────────────────────────

// The popup always opens on "Streams". Tabs follow the WAI-ARIA tabs pattern: click, or
// arrow keys / Home / End while a tab has focus.
function initTabs() {
  const tabs = [...document.querySelectorAll('.tabs .tab')];
  const select = (tab, focus) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) tab.focus();
    window.scrollTo(0, 0);
  };
  const visible = () => tabs.filter(t => t.offsetParent !== null);
  for (const tab of tabs) {
    tab.addEventListener('click', () => select(tab, false));
    tab.addEventListener('keydown', (e) => {
      const list = visible();
      const i = list.indexOf(tab);
      let next = null;
      if (e.key === 'ArrowRight') next = list[(i + 1) % list.length];
      else if (e.key === 'ArrowLeft') next = list[(i - 1 + list.length) % list.length];
      else if (e.key === 'Home') next = list[0];
      else if (e.key === 'End') next = list[list.length - 1];
      if (next) { e.preventDefault(); select(next, true); }
    });
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// One rule per line (see StreamShared.parseDomainRule). Regex rules (~…) keep their case.
function parseDomainList(text) {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))
    .map(line => (/^[!\-]*~/.test(line) ? line : line.toLowerCase()));
}

async function saveSettings(partial) {
  const result = await browser.storage.local.get('settings');
  const current = { ...defaults, ...(result.settings || {}) };
  const updated = { ...current, ...partial };
  await browser.storage.local.set({ settings: updated });

  // Also notify background script
  browser.runtime.sendMessage({
    type: 'updateSettings',
    settings: updated
  }).catch(() => {});
}

