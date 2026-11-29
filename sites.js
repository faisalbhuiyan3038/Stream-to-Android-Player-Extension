// Site handlers ported from vid-downloader (the author's download extension; reformatted build,
// origin given as "bg:<line> <name>"). Classic script for the background (Chromium importScripts,
// Firefox background.scripts), exposes globalThis.SiteHandlers. Uses the background's globals at
// call time: addAnalysisRule, addCandidate, tabForWorkerRequest, DetectRules, browser.
//
// A handler turns a site's own API answer or page data into stream candidates in vid-downloader's
// item shape: { url, type: 'hls'|'dash'|'direct', mediaType, manifestContent, customDecryptionKey,
// customIv, headers (lower-case map), pageTitle, duration, lang, label } → addCandidate().
(function (root) {
  'use strict';

  const norm = u => DetectRules.normalizeUrl(u);
  const isHttp = u => typeof u === 'string' && /^https?:\/\//i.test(u);
  const hostIs = (u, h) => { try { const x = new URL(u).hostname.toLowerCase(); return x === h || x.endsWith(`.${h}`); } catch { return false; } };
  const first = (...v) => v.find(x => x !== undefined && x !== null);

  // This extension's request-header record → vid-downloader's lower-case header map
  function headerMap(rec) {
    if (!rec) return null;
    const h = {};
    if (rec.referer) h.referer = rec.referer;
    if (rec.origin) h.origin = rec.origin;
    if (rec.userAgent) h['user-agent'] = rec.userAgent;
    if (rec.cookie) h.cookie = rec.cookie;
    for (const [k, v] of Object.entries(rec.extra || {})) h[k] = v;
    return Object.keys(h).length ? h : null;
  }

  // vid-downloader bg:1725 P(): a fetch made to look like the page's (Referer/Origin/extra headers
  // through a temporary DNR rule). → { success, status, content (text | Uint8Array), headers }
  async function siteFetch(url, headers, { credentials = 'include', method = 'GET', body, responseType = 'text', range, timeoutMs = 10000, maxRetries = 2 } = {}) {
    const rec = headers ? {
      referer: headers.referer || headers.Referer || '',
      origin: headers.origin || headers.Origin || '',
      cookie: headers.cookie || '',
      extra: Object.fromEntries(Object.entries(headers).filter(([k]) => /^(x-|authorization$)/i.test(k)))
    } : null;
    let lastStatus = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const ruleId = rec ? await addAnalysisRule(url, rec) : 0;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const init = { method, credentials, signal: ctl.signal, headers: {} };
        if (range) init.headers.Range = range;
        if (body != null) init.body = body;
        if (headers && headers['content-type'] && body != null) init.headers['Content-Type'] = headers['content-type'];
        const res = await fetch(url, init);
        lastStatus = res.status;
        if (res.ok) {
          const content = responseType === 'arrayBuffer' ? new Uint8Array(await res.arrayBuffer()) : await res.text();
          return { success: true, status: res.status, content, headers: res.headers };
        }
        if (res.status === 403 || res.status === 429 || res.status < 500) return { success: false, status: res.status };
      } catch (e) {
        lastStatus = 0;
      } finally {
        clearTimeout(timer);
        if (ruleId) browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
      }
      await new Promise(r => setTimeout(r, 500 * Math.pow(2, attempt)));
    }
    return { success: false, status: lastStatus };
  }

  const contentTypeOf = d => ((d.responseHeaders || []).find(h => (h.name || '').toLowerCase() === 'content-type') || {}).value || '';
  const isJsonType = ct => /application\/json|\+json\b/i.test(ct || '');

  function dedupe(list) {
    const seen = new Set();
    return list.filter((c) => { const k = norm(c.url) || c.url; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  // ── VK (bg:6040-6170) ──────────────────────────────────────────────────────
  const VK_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
  const VK_ORIGIN = 'https://vkvideo.ru';
  function vkJsonString(s) {
    if (!s) return '';
    try { return JSON.parse(`"${s}"`); } catch {
      try { return JSON.parse(`"${s.replace(/\\(?!["\\/bfnrtu])/g, '\\\\').replace(/"/g, '\\"')}"`); } catch { return s; }
    }
  }
  function vkFind(obj) {
    const keys = [{ key: 'dash_live', type: 'dash' }, { key: 'dash_live_playback', type: 'dash' }, { key: 'hls_live_ondemand', type: 'hls' }, { key: 'hls_live', type: 'hls' }, { key: 'hls_live_playback', type: 'hls' },
      { key: 'hls', type: 'hls' }, { key: 'dash_sep', type: 'dash' }, { key: 'dash_webm', type: 'dash' }, { key: 'dash_ondemand', type: 'dash' }];
    const out = [];
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (o.player && o.player.params) {
        for (const p of Array.isArray(o.player.params) ? o.player.params : [o.player.params]) {
          for (const k of keys) if (isHttp(p[k.key])) out.push({ url: p[k.key], type: k.type, source: `VK_${k.key}` });
        }
      }
      for (const v of Object.values(o)) if (typeof v === 'object') walk(v);
    };
    walk(obj);
    return out;
  }
  const vk = {
    name: 'vk',
    match: d => typeof d.url === 'string' && /vk\.com|vkvideo\.ru|vk\.ru/.test(d.url) && (d.url.includes('al_video.php?act=show') || (d.url.includes('video_ext.php') && d.url.includes('oid='))),
    async parse(d, h) {
      if (d.url.includes('video_ext.php')) {
        try {
          const res = await fetch(d.url, { credentials: 'include' });
          if (!res.ok) return [];
          const text = await res.text();
          const map = new Map([['hls_live', 'hls'], ['hls_live_ondemand', 'hls'], ['hls_live_playback', 'hls'], ['dash_live', 'dash'], ['dash_live_playback', 'dash'], ['hls', 'hls'], ['dash_sep', 'dash']]);
          const re = /"(hls(?:_live(?:_ondemand|_playback)?)?|dash_(?:live(?:_playback)?|sep))"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
          const out = [];
          let m;
          while ((m = re.exec(text)) !== null) {
            const u = vkJsonString(m[2]);
            if (map.has(m[1]) && isHttp(u)) out.push({ url: u, type: map.get(m[1]), source: `VK_ext_${m[1]}` });
          }
          return dedupe(out);
        } catch { return []; }
      }
      const referer = (h && h.referer) || '';
      const id = (referer.match(/video(-?\d+_\d+)/) || [])[1];
      if (!id) return [];
      try {
        const res = await fetch(d.url, {
          method: 'POST', credentials: 'include', body: `al=1&video=${id}`,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });
        if (!res.ok) return [];
        const text = await res.text();
        const start = text.indexOf('[');
        if (start < 0) return [];
        let depth = 0;
        let end = start;
        for (let i = start; i < text.length; i++) {
          if (text[i] === '[') depth++;
          if (text[i] === ']') depth--;
          if (depth === 0) { end = i + 1; break; }
        }
        return dedupe(vkFind(JSON.parse(text.slice(start, end))));
      } catch { return []; }
    }
  };
  void VK_UA; void VK_ORIGIN;

  // ── Vimeo (bg:6170-6230) ───────────────────────────────────────────────────
  function vimeoFiles(cfg) { return (cfg && (cfg.files || (cfg.request && cfg.request.files) || (cfg.video && cfg.video.files))) || null; }
  function vimeoCdnUrl(x) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.url === 'string') return x.url;
    if (!x.cdns || typeof x.cdns !== 'object') return null;
    const c = x.cdns[x.defaultCdn || x.default_cdn] || Object.values(x.cdns).find(v => v && (typeof v.avcUrl === 'string' || typeof v.avc_url === 'string' || typeof v.url === 'string'));
    return (c && (c.avcUrl || c.avc_url || c.url)) || null;
  }
  // vid-downloader na(): a Vimeo player config → HLS, DASH (.mpd only), text tracks
  function vimeoCandidates(cfg, headers = null) {
    if (!cfg || typeof cfg !== 'object' || !Number.isFinite(Number(cfg.video && cfg.video.id))) return [];
    const files = vimeoFiles(cfg);
    const title = typeof cfg.video.title === 'string' ? cfg.video.title : null;
    const duration = Number.isFinite(Number(cfg.video.duration)) ? Number(cfg.video.duration) : null;
    const out = [];
    const hls = vimeoCdnUrl(files && files.hls);
    if (isHttp(hls)) out.push({ url: hls, type: 'hls', headers, pageTitle: title, duration });
    const dash = vimeoCdnUrl(files && files.dash);
    try { if (isHttp(dash) && new URL(dash).pathname.toLowerCase().endsWith('.mpd')) out.push({ url: dash, type: 'dash', headers, pageTitle: title, duration }); } catch { /* bad URL */ }
    for (const t of Array.isArray(cfg.textTracks) ? cfg.textTracks : ((cfg.request && cfg.request.text_tracks) || [])) {
      if (t && isHttp(t.url)) out.push({ url: t.url, type: 'direct', mediaType: 'subs', lang: t.lang || '', label: t.label || t.lang || '', headers });
    }
    return out;
  }
  const vimeo = {
    name: 'vimeo',
    match(d) { try { const u = new URL(d.url); return u.hostname === 'player.vimeo.com' && /^\/video\/\d+\/config$/.test(u.pathname); } catch { return false; } },
    async parse(d, h) {
      const r = await siteFetch(d.url, h);
      if (!r.success) return [];
      try { return vimeoCandidates(JSON.parse(r.content), h || (d.initiator ? { referer: d.initiator } : null)); } catch { return []; }
    }
  };

  // ── Weverse (bg:6230-6265) ─────────────────────────────────────────────────
  const weverse = {
    name: 'weverse',
    match(d) { try { const u = new URL(d.url); return u.hostname === 'global.apis.naver.com' && u.pathname.includes('/weverse/wevweb/video/') && u.pathname.includes('/playInfo'); } catch { return false; } },
    async parse(d, h) {
      if (!h) return [];
      const r = await siteFetch(d.url, h);
      if (!r.success) return [];
      let playback;
      try { playback = JSON.parse(r.content).playback; } catch { return []; }
      if (!playback) return [];
      const out = [];
      let m;
      const hlsRe = /nvod:m3u="([^"]+)"/g;
      while ((m = hlsRe.exec(playback)) !== null) if (isHttp(m[1].trim())) out.push({ url: m[1].trim(), type: 'hls', headers: h });
      const baseRe = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/g;
      while ((m = baseRe.exec(playback)) !== null) {
        const u = m[1].trim();
        if (u.endsWith('/')) continue;
        try {
          const abs = new URL(u, d.url).href;
          if (/\.(mp4|m4v|mkv|webm|mov)$/i.test(new URL(abs).pathname)) out.push({ url: abs, type: 'direct', headers: h });
        } catch { /* bad URL */ }
      }
      return dedupe(out);
    }
  };

  // ── Bilibili (bg:6266-6350) ────────────────────────────────────────────────
  // vid-downloader rebuilds the DASH tracks ("reconstructed direct") and lets ffmpeg map them;
  // here they become one synthesised MPD (SegmentBase with Bilibili's own index ranges), which
  // every player and both downloaders read.
  const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function bilibiliDrm(data) {
    const t = first(data && data.drm_type, data && data.drmType);
    const tech = Number(first(data && data.drm_tech_type, data && data.drmTechType));
    const dash = (data && data.dash) || {};
    const tracks = [...(Array.isArray(dash.video) ? dash.video : []), ...bilibiliAudio(dash)];
    const pssh = tracks.some(x => x && typeof x.widevine_pssh === 'string' && x.widevine_pssh.trim());
    return !!(t || tech > 0 || pssh || (data && (data.is_drm === true || data.isDrm === true)));
  }
  function bilibiliAudio(dash) {
    return [...(Array.isArray(dash && dash.audio) ? dash.audio : []), ...(dash && dash.dolby && Array.isArray(dash.dolby.audio) ? dash.dolby.audio : []), ...(dash && dash.flac && dash.flac.audio ? [dash.flac.audio] : [])];
  }
  function bilibiliRep(t, kind, n) {
    const url = first(t.baseUrl, t.base_url, t.url);
    if (!isHttp(url)) return '';
    const sb = t.SegmentBase || t.segment_base || t.segmentBase || {};
    const init = first(sb.Initialization, sb.initialization);
    const index = first(sb.indexRange, sb.index_range);
    if (!init || !index) return '';
    const mime = first(t.mimeType, t.mime_type) || (kind === 'video' ? 'video/mp4' : 'audio/mp4');
    const attrs = [`id="${kind}${n}"`, `mimeType="${xml(mime)}"`, `codecs="${xml(t.codecs || '')}"`, `bandwidth="${Number(t.bandwidth) || 1}"`];
    if (kind === 'video') {
      if (t.width) attrs.push(`width="${Number(t.width)}"`);
      if (t.height) attrs.push(`height="${Number(t.height)}"`);
      const fr = first(t.frameRate, t.frame_rate);
      if (fr) attrs.push(`frameRate="${xml(fr)}"`);
    }
    return `<Representation ${attrs.join(' ')}><BaseURL>${xml(url)}</BaseURL><SegmentBase indexRange="${xml(index)}"><Initialization range="${xml(init)}"/></SegmentBase></Representation>`;
  }
  // vid-downloader ra(): Bilibili's play info (`__playinfo__.data` / playurl `data`) → a candidate
  function bilibiliCandidate(data, pageUrl) {
    if (!data || typeof data !== 'object' || !data.dash || typeof data.dash !== 'object') return null;
    const dash = data.dash;
    const duration = Number(dash.duration) > 0 ? Number(dash.duration) : Number(data.timelength) > 0 ? Number(data.timelength) / 1000 : 0;
    const videos = (Array.isArray(dash.video) ? dash.video : []).map((t, i) => bilibiliRep(t, 'video', i)).filter(Boolean);
    const audios = bilibiliAudio(dash).map((t, i) => bilibiliRep(t, 'audio', i)).filter(Boolean);
    if (!videos.length && !audios.length) return null;
    const mpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" minBufferTime="PT1.5S"${duration ? ` mediaPresentationDuration="PT${duration.toFixed(3)}S"` : ''}>
<Period id="0">${videos.length ? `<AdaptationSet id="1" contentType="video" segmentAlignment="true">${videos.join('')}</AdaptationSet>` : ''}${audios.length ? `<AdaptationSet id="2" contentType="audio" lang="und">${audios.join('')}</AdaptationSet>` : ''}</Period>
</MPD>`;
    let synthetic;
    try {
      const u = new URL(pageUrl);
      synthetic = `${u.origin}/__sap_inline/bilibili-${DetectRules.normalizeUrl(pageUrl).length}-${hashStr(pageUrl)}.mpd`;
    } catch { return null; }
    return { url: synthetic, type: 'dash', manifestContent: mpd, headers: { referer: pageUrl }, duration: duration || null, isDrm: bilibiliDrm(data) };
  }
  const bilibiliSeen = new Map(); // tabId → Set(bvid:cid)
  const bilibili = {
    name: 'bilibili',
    match(d) { try { const u = new URL(d.url); return u.hostname === 'api.bilibili.com' && u.pathname === '/x/player/wbi/playurl'; } catch { return false; } },
    async parse(d, h) {
      if (!h) return [];
      let key = null;
      try { const q = new URL(d.url).searchParams; key = q.get('bvid') && q.get('cid') ? `${q.get('bvid')}:${q.get('cid')}` : null; } catch { /* no key */ }
      const seen = bilibiliSeen.get(d.tabId) || new Set();
      if (key && seen.has(key)) return [];
      if (key) { seen.add(key); bilibiliSeen.set(d.tabId, seen); }
      const r = await siteFetch(d.url, h);
      if (!r.success) { if (key) seen.delete(key); return []; }
      try {
        const c = bilibiliCandidate(JSON.parse(r.content).data, h.referer || d.initiator || d.url);
        if (!c && key) seen.delete(key);
        return c ? [c] : [];
      } catch { if (key) seen.delete(key); return []; }
    },
    clearState(tabId) { if (tabId === undefined) bilibiliSeen.clear(); else bilibiliSeen.delete(tabId); }
  };

  // ── PikPak (bg:6351-6440): each media of a file is a quality of its own ────
  const pikpak = {
    name: 'pikpak',
    match(d) {
      try {
        const u = new URL(d.url);
        const host = u.hostname.toLowerCase();
        const path = u.pathname.toLowerCase();
        if (!host.includes('mypikpak.com') || !path.includes('file') || !path.includes('info') || (!host.includes('api') && !path.includes('/drive/'))) return false;
        const ct = contentTypeOf(d);
        return ct ? isJsonType(ct) : true;
      } catch { return false; }
    },
    async parse(d, h) {
      if (!h) return [];
      const r = await siteFetch(d.url, h);
      if (!r.success) return [];
      let info;
      try { info = JSON.parse(r.content).file_info; } catch { return []; }
      if (!info || !Array.isArray(info.medias)) return [];
      const name = typeof info.name === 'string' ? info.name : '';
      const out = [];
      for (const m of info.medias) {
        const u = m && m.link && m.link.url;
        if (!isHttp(u)) continue;
        const quality = first(m.resolution_name, m.media_name) || '';
        const audioOnly = m.video && !m.video.video_codec && !Number(m.video.width) && m.video.audio_codec;
        out.push({ url: u, type: 'direct', mediaType: audioOnly ? 'audio' : 'video', pageTitle: [name.replace(/\.[^.]+$/, ''), quality].filter(Boolean).join(' '), duration: Number(m.video && m.video.duration) || null });
      }
      return dedupe(out);
    }
  };

  // ── Showroom (bg:6441-6460) ────────────────────────────────────────────────
  const showroom = {
    name: 'showroom',
    match: d => typeof d.url === 'string' && d.url.includes('showroom-live.com/api/live/streaming_url'),
    async parse(d) {
      try {
        const res = await fetch(d.url, { credentials: 'include' });
        if (!res.ok) return [];
        const j = await res.json();
        return (j && Array.isArray(j.streaming_url_list) ? j.streaming_url_list : [])
          .filter(s => isHttp(s.url))
          .map(s => ({ url: s.url, type: s.type === 'dash' || s.url.includes('.mpd') ? 'dash' : 'hls' }));
      } catch { return []; }
    }
  };

  // ── iQIYI (bg:6461-6510) ───────────────────────────────────────────────────
  // vid-downloader oa(): the player data's own m3u8 text (a manifest, not an address) + subtitles
  function iqiyiCandidates(raw, pageUrl, { includeSubtitles = true } = {}) {
    const r = (raw && raw.__dash) || raw;
    if (!r || typeof r !== 'object' || typeof pageUrl !== 'string' || !pageUrl || !r.data) return [];
    const out = [];
    const program = r.data.program || {};
    const v = Array.isArray(program.video) ? program.video.find(x => x && typeof x.m3u8 === 'string' && x.m3u8.trim()) : null;
    if (v) {
      let origin = 'https://www.iq.com';
      try { origin = new URL(pageUrl).origin; } catch { /* default */ }
      out.push({ url: `${origin}/__sap_inline/iq-${hashStr(v.m3u8)}-${v.m3u8.length}.m3u8`, type: 'hls', manifestContent: v.m3u8, headers: { referer: pageUrl } });
    }
    const base = r.data.dstl;
    if (includeSubtitles && typeof base === 'string' && base) {
      for (const s of Array.isArray(program.stl) ? program.stl : []) {
        if (!s || typeof s._name !== 'string' || !s._name.trim()) continue;
        for (const k of ['srt', 'webvtt']) {
          if (typeof s[k] !== 'string' || !s[k]) continue;
          try { out.push({ url: new URL(s[k], base).href, type: 'direct', mediaType: 'subs', lang: '', label: s._name.trim() }); } catch { /* bad URL */ }
        }
      }
    }
    return out;
  }
  const iqiyiDash = {
    name: 'iqiyi-dash',
    match(d) { try { const u = new URL(d.url); return u.hostname === 'intl-api.iq.com' && u.pathname.endsWith('/dash'); } catch { return false; } },
    async parse(d, h) {
      const r = await siteFetch(d.url, h);
      if (!r.success) return [];
      try { return iqiyiCandidates(JSON.parse(r.content), d.initiator || (h && h.referer) || '', { includeSubtitles: false }); } catch { return []; }
    }
  };
  const iqiyiVideos = {
    name: 'iqiyi-videos',
    match: d => typeof d.url === 'string' && d.url.includes('video.iqiyi.com/videos'),
    async parse(d) {
      try {
        const res = await fetch(d.url);
        if (!res.ok) return [];
        const j = await res.json();
        const out = [];
        for (const o of (j && j.d) || []) for (const u of [o.URL, o.URL2]) if (isHttp(u)) out.push({ url: u, type: 'direct', mediaType: 'video' });
        return dedupe(out);
      } catch { return []; }
    }
  };

  // ── Streamate (bg:6511-6535) ───────────────────────────────────────────────
  const streamateSeen = new Map();
  const streamate = {
    name: 'streamate',
    match: d => typeof d.url === 'string' && d.url.includes('manifest-server.naiadsystems.com/live/'),
    async parse(d) {
      const seen = streamateSeen.get(d.tabId) || new Set();
      if (seen.has(d.url)) return [];
      seen.add(d.url);
      streamateSeen.set(d.tabId, seen);
      try {
        const res = await fetch(d.url);
        if (!res.ok) { seen.delete(d.url); return []; }
        const j = await res.json();
        const enc = j && j.formats && j.formats['flv-http'] && j.formats['flv-http'].encodings;
        return Array.isArray(enc) ? enc.filter(e => isHttp(e.location)).map(e => ({ url: e.location, type: 'direct', mediaType: 'video' })) : [];
      } catch { seen.delete(d.url); return []; }
    },
    clearState(tabId) { if (tabId === undefined) streamateSeen.clear(); else streamateSeen.delete(tabId); }
  };

  // ── vidlove (bg:6536-6565) ─────────────────────────────────────────────────
  const vidlove = {
    name: 'vidlove',
    match(d, h) {
      if (!isJsonType(contentTypeOf(d))) return false;
      return hostIs(d.url, 'api.shows.st') || hostIs(d.initiator || '', 'player.vidlove.cc') || hostIs((h && h.origin) || '', 'player.vidlove.cc') || hostIs((h && h.referer) || '', 'player.vidlove.cc');
    },
    async parse(d, h) {
      const r = await siteFetch(d.url, h, { credentials: 'omit' });
      if (!r.success) return [];
      try {
        const src = JSON.parse(r.content).source;
        const hasUrl = src && isHttp(src.url);
        const hasManifest = src && typeof src.manifest === 'string' && src.manifest.trimStart().startsWith('#EXTM3U');
        if (!hasUrl && !hasManifest) return [];
        return [{ url: hasUrl ? src.url : d.url, type: 'hls', headers: h, ...(hasManifest ? { manifestContent: src.manifest } : {}) }];
      } catch { return []; }
    }
  };

  // ── anidap (bg:6566-6590) ──────────────────────────────────────────────────
  const anidap = {
    name: 'anidap',
    match(d) {
      try {
        const u = new URL(d.url);
        if (!hostIs(d.url, 'anidap.lol')) return false;
        const parts = u.pathname.toLowerCase().split('/');
        return parts.some((p, i) => p === 'api' && parts[i + 1] === 'sources');
      } catch { return false; }
    },
    async parse(d, h) {
      const r = await siteFetch(d.url, h, { credentials: 'omit' });
      if (!r.success) return [];
      try {
        const list = JSON.parse(r.content).sources;
        return Array.isArray(list) ? list.map(x => x && x.url).filter(isHttp).map(u => ({ url: u, type: 'hls' })) : [];
      } catch { return []; }
    }
  };

  // ── "rou": an m3u8 hidden in a PNG chunk named roUd (bg:6591-6660) ─────────
  const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
  function pngChunk(bytes) {
    if (bytes.length < 8 || !PNG_SIG.every((b, i) => bytes[i] === b)) return null;
    let o = 8;
    let sawHeader = false;
    let sawEnd = false;
    let payload = null;
    while (o < bytes.length) {
      if (bytes.length - o < 12) return null;
      const len = (bytes[o] * 16777216 + (bytes[o + 1] << 16) + (bytes[o + 2] << 8) + bytes[o + 3]) >>> 0;
      const type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
      const data = o + 8;
      const next = data + len + 4;
      if (next > bytes.length || !/^[A-Za-z]{4}$/.test(type)) return null;
      if (!sawHeader) { if (type !== 'IHDR' || len !== 13) return null; sawHeader = true; }
      if (type === 'roUd') { if (payload || len < 1) return null; payload = bytes.slice(data, data + len); }
      if (type === 'IEND') { if (len !== 0) return null; sawEnd = true; o = next; break; }
      o = next;
    }
    return sawHeader && sawEnd && o === bytes.length ? payload : null;
  }
  async function inflate(bytes) {
    if (typeof DecompressionStream !== 'function') return null;
    const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function playlistFromPng(bytes) {
    const p = pngChunk(bytes);
    if (!p) return null;
    try {
      const raw = (p[0] & 1) ? await inflate(p.slice(1)) : p.slice(1);
      if (!raw) return null;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      return text.trimStart().startsWith('#EXTM3U') ? text : null;
    } catch { return null; }
  }
  const rouPng = {
    name: 'rou-png',
    match(d) {
      if (contentTypeOf(d).toLowerCase().split(';')[0].trim() !== 'image/png') return false;
      try { const p = new URL(d.url).pathname.toLowerCase(); return p.includes('/hls/') && p.endsWith('/index.png'); } catch { return false; }
    },
    async parse(d, h) {
      const r = await siteFetch(d.url, h, { responseType: 'arrayBuffer', maxRetries: 1 });
      if (!r.success) return [];
      const text = await playlistFromPng(r.content);
      return text ? [{ url: d.url.replace(/\.png(?=$|[?#])/i, '.m3u8'), type: 'hls', manifestContent: text, headers: h }] : [];
    }
  };

  // ── TwitCasting (bg:6661-6680), CNTV (bg:6681-6700) ────────────────────────
  const twitcasting = {
    name: 'twitcasting',
    match: d => typeof d.url === 'string' && d.url.includes('twitcasting.tv/streamserver.php'),
    async parse(d, h) {
      const r = await siteFetch(d.url, h);
      if (!r.success) return [];
      try {
        const streams = (JSON.parse(r.content)['tc-hls'] || {}).streams;
        if (!streams || typeof streams !== 'object') return [];
        const noCookie = h ? Object.fromEntries(Object.entries(h).filter(([k]) => k.toLowerCase() !== 'cookie')) : null;
        return Object.values(streams).filter(isHttp).map(u => ({ url: u, type: 'hls', headers: noCookie && Object.keys(noCookie).length ? noCookie : null }));
      } catch { return []; }
    }
  };
  const cntv = {
    name: 'cntv',
    match(d) { try { const u = new URL(d.url); return hostIs(d.url, 'cntv.cn') && u.pathname.startsWith('/api/getHttpVideoInfo'); } catch { return false; } },
    async parse(d, h) {
      const r = await siteFetch(d.url, h);
      if (!r.success) return [];
      try { const u = JSON.parse(r.content).hls_url; return isHttp(u) ? [{ url: u, type: 'hls', headers: h }] : []; } catch { return []; }
    }
  };

  const NETWORK = [vk, vimeo, weverse, bilibili, pikpak, showroom, iqiyiDash, iqiyiVideos, streamate, vidlove, anidap, rouPng, twitcasting, cntv];

  function hashStr(s) {
    let h = 0;
    const str = String(s);
    for (let i = 0; i < str.length; i++) { h = (h << 5) - h + str.charCodeAt(i); h |= 0; }
    return (h >>> 0).toString(16);
  }

  // ── mp4-proxy wrapper (bg:6731 Ob) ─────────────────────────────────────────
  function unwrapMp4Proxy(url) {
    try {
      const u = new URL(url);
      if (!u.pathname.toLowerCase().endsWith('/mp4-proxy')) return null;
      const inner = u.searchParams.get('url');
      const headers = u.searchParams.get('headers');
      return inner && headers ? { url: inner, headers: JSON.parse(headers) } : null;
    } catch { return null; }
  }

  // ── entry points used by background.js ─────────────────────────────────────
  // A response the background saw (onHeadersReceived). Returns true when a site handler took
  // it (the generic detection is then skipped, as in vid-downloader's kf()).
  async function handleResponse(details, reqHeaders) {
    const h = headerMap(reqHeaders);
    const proxied = unwrapMp4Proxy(details.url);
    const handler = proxied ? null : NETWORK.find((p) => { try { return p.match(details, h); } catch { return false; } });
    if (!proxied && !handler) return false;
    const tabId = details.tabId >= 0 ? details.tabId : await tabForWorkerRequest(details);
    if (tabId == null) return true;
    if (proxied) {
      await addCandidate(tabId, { url: proxied.url, type: /\.m3u8(?:[?#]|$)/i.test(proxied.url) ? 'hls' : /\.mpd(?:[?#]|$)/i.test(proxied.url) ? 'dash' : 'direct', headers: proxied.headers }, reqHeaders);
      return true;
    }
    let found = [];
    try { found = await handler.parse({ ...details, tabId }, h) || []; } catch { found = []; }
    for (const c of found) await addCandidate(tabId, c, reqHeaders);
    return true;
  }

  // ── content-script messages (vid-downloader bg:8512 Cp) ────────────────────
  const YAS_HOST = /^(?:www\.)?(?:yasyadong|yaskorea)\d+\.tv$/i;
  // yasyadong/yaskorea: the page decrypts an envelope { id: { m: m3u8 text, k: base64 AES key } };
  // the key goes into the playlist (bg:8526-8556 checks kept: https, the key path /__k/<id>, 16 bytes)
  function yasyadongCandidate(m, senderUrl) {
    let page;
    try { page = new URL(senderUrl); } catch { return null; }
    const id = typeof m.id === 'string' ? m.id.toUpperCase() : '';
    const text = m.manifest;
    if (page.protocol !== 'https:' || !YAS_HOST.test(page.hostname) || !/^[0-9A-F]{32}$/.test(id) || typeof text !== 'string'
      || text.length > 2 * 1024 * 1024 || !text.startsWith('#EXTM3U') || !/^#EXTINF:/m.test(text)) return null;
    let keyHex = null;
    let keyUrl = null;
    for (const line of text.match(/^#EXT-X-KEY:.*$/gm) || []) {
      const method = (line.match(/\bMETHOD=([^,\s]+)/) || [])[1];
      if (method === 'NONE') continue;
      if (method !== 'AES-128' || typeof m.key !== 'string') return null;
      let uri;
      let raw;
      try { uri = new URL((line.match(/\bURI="([^"]+)"/) || [])[1], page); raw = atob(m.key); } catch { return null; }
      if (raw.length !== 16 || uri.protocol !== 'https:' || uri.username || uri.password || (keyUrl && keyUrl !== uri.href)) return null;
      const kid = (uri.pathname.match(/^\/__k\/([0-9a-f]{32})$/i) || [])[1];
      if (kid && kid.toUpperCase() !== id) return null;
      keyUrl = uri.href;
      keyHex = Array.from(raw, c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    }
    return { url: `${page.origin}/hls/${id}.m3u8`, type: 'hls', manifestContent: text, customDecryptionKey: keyHex, headers: { referer: senderUrl } };
  }

  // Returns true when the message was a site command (handled asynchronously)
  function handleCommand(m, sender) {
    if (!m || typeof m.command !== 'string' || !sender || !sender.tab) return false;
    const tabId = sender.tab.id;
    const title = m.pageTitle || '';
    let list = null;
    switch (m.command) {
      case 'meta-stream-detected':
        if (m.stream && typeof m.stream.url === 'string' && m.stream.type) {
          // inline live DASH cannot be refreshed: left out (bg:5765)
          if (m.stream.manifestContent && /type="dynamic"/.test(m.stream.manifestContent)) return true;
          let url = m.stream.url;
          if (/^mvd-inline:/.test(url)) {
            let origin = 'https://www.facebook.com';
            try { origin = new URL(m.pageUrl || sender.url).origin; } catch { /* default */ }
            url = `${origin}/__sap_inline/meta-${hashStr(m.stream.manifestContent || url)}.mpd`;
          }
          list = [{ url, type: m.stream.type, manifestContent: m.stream.manifestContent || null, headers: { referer: m.pageUrl || sender.url }, pageTitle: title }];
        }
        break;
      case 'bilibili-page-state': {
        const c = m.payload && bilibiliCandidate(m.payload, m.pageUrl || sender.url);
        if (c) list = [{ ...c, pageTitle: title }];
        break;
      }
      case 'vimeo-player-config':
        list = vimeoCandidates(m.payload, { referer: m.playerUrl || sender.url });
        break;
      case 'iqiyi-playerdata':
        if (typeof m.pageUrl === 'string') list = iqiyiCandidates(m.payload, m.pageUrl).map(c => ({ ...c, pageTitle: c.type === 'hls' ? title : '' }));
        break;
      case 'yasyadong-envelope': {
        const c = yasyadongCandidate(m, sender.url || '');
        if (c) list = [{ ...c, pageTitle: title }];
        break;
      }
      default:
        return false;
    }
    (async () => { for (const c of list || []) await addCandidate(tabId, c, null); })().catch(() => {});
    return true;
  }

  function clearTab(tabId) {
    for (const p of NETWORK) if (typeof p.clearState === 'function') p.clearState(tabId);
  }

  root.SiteHandlers = {
    handleResponse, handleCommand, clearTab, siteFetch, headerMap, yasyadongCandidate,
    // exported for the content-script commands and the unit tests
    vimeoCandidates, bilibiliCandidate, iqiyiCandidates, playlistFromPng, unwrapMp4Proxy, vkFind, hashStr,
    NETWORK
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
