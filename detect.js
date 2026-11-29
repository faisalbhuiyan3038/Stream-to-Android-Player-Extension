// Detection rules ported from vid-downloader (the author's download extension; reformatted
// build, function names given as "bg:<line> <name>()"). Pure functions, no browser APIs, so the
// background (Chromium importScripts, Firefox background.scripts) and the Node unit tests share
// them. Exposes globalThis.DetectRules.
(function (root) {
  'use strict';

  // bg:3 et — extensions by kind
  const EXT = {
    VIDEO: ['mp4', 'webm', 'ts', 'ogg', 'mov', 'avi', 'mkv', 'flv', '3gp', 'wmv', 'm4v'],
    AUDIO: ['m4a', 'mp3', 'wav', 'flac', 'aac', 'ogg', 'oga', 'opus', 'mka'],
    SUBTITLE: ['vtt', 'webvtt', 'srt', 'ssa', 'ass', 'ttml', 'sub', 'smi', 'rt', 'mpl', 'pjs', 'jss', 'stl']
  };
  // bg:5879 — segment extensions are never media of their own; ".ts" is handled by the caller
  // (this extension keeps a bare .ts stream and hides playlist segments by isSegmentOf)
  const SEGMENT_EXT = ['m4s', 'ts'];
  const MEDIA_EXT = [...EXT.VIDEO.filter(e => !SEGMENT_EXT.includes(e)), ...EXT.AUDIO];
  const SUB_EXT = EXT.SUBTITLE;
  const HLS_MASTER_API = /\/api\/playlist\/master\//i;
  const FB_LIVE_DASH = [/^https:\/\/(?:[^/]+\.)*fbcdn\.net\/.*\/live-dash\/.*\/dash-[^/]+-[av]\//i];
  const INIT_SEGMENT = /(^|\/)(init|header)\.(mp4|m4s)(?:$|[?#])/i;
  const DASH_SEGMENT = /(?:^|\/)dash-segment-[a-z0-9]+(?:-[a-z0-9]+)*\.(?:webm|mp4|m4s)$/i;
  const SEGMENT_QUERY = /[?&](?:start_seq|mse_seq|part|segment|chunk|frag|byterange|range)=/i;
  const MANIFEST_PATH_HINT = /(?:^|\/)(?:hls|m3u8|dash|mpd)(?:[-_][^/?#]+)?(?:\/|$)/i;
  const MANIFEST_TXT = /(?:^|\/)(?:master|manifest|playlist|index|video|audio|variant)(?:[-_.][^/?#]+)?\.txt(?:$|[?#])/i;
  const MANIFEST_JSON = /(?:^|\/)(?:master|manifest|playlist|index|video|audio|variant)(?:[-_.][^/?#]+)?\.json(?:$|[?#])/i;
  const MANIFEST_HOST_HINT = /(?:^|[.-])(?:hls|m3u8|dash|mpd)(?:[.-]|$)/i;
  const BIG_NO_EXT = 5 * 1024 * 1024;
  const SNIFF_TYPES = new Set(['media', 'other', 'xmlhttprequest']);
  const DIRECT_MIME = new Set(['application/mp4', 'application/ogg']);
  const SUB_MIME = new Set(['text/vtt', 'application/x-webvtt', 'application/x-subrip', 'application/x-srt', 'application/ttml+xml',
    'application/x-ttml+xml', 'application/dfxp+xml', 'application/x-ssa', 'text/x-ssa', 'application/x-timedtext', 'application/x-caption']);
  const GENERIC_MIME = new Set(['text/plain', 'text/html', 'application/xml', 'text/xml', 'application/xhtml+xml', 'application/octet-stream',
    'binary/octet-stream', 'application/binary', 'application/x-binary', 'application/force-download', 'application/x-download']);
  // bg:5881 Hd / Aw — hosts known to serve manifests under other names
  const JSON_MANIFEST_URLS = [/^https:\/\/(?:[^/]+\.)*asuka-vod\.site(?:\/.*)?\/index\.json(?:\?.*)?$/i, /^https:\/\/[^/]+\/[^/?#]+\/index\.json(?:\?.*)?$/i];
  const SNIFF_HOSTS = [{ url: /^https:\/\/(?:[^/]+\.)*vdnext\.com(?:\/|$)/i }, { url: /^https:\/\/(?:[^/]+\.)*neocdn2\.com(?:\/|$)/i },
    { url: /^https:\/\/(?:[^/]+\.)*yavidssgood\.com(?:\/|$)/i }, { initiator: /^https:\/\/(?:[^/]+\.)*kisscloud\.online(?:\/|$)/i },
    { initiator: /^https:\/\/(?:[^/]+\.)*ruplayer\.org(?:\/|$)/i }];

  // bg:5884 _o() — extension of the last path part
  function extOf(u) {
    const name = (String(u || '').split(/[?#]/, 1)[0].split('/').pop()) || '';
    const dot = name.lastIndexOf('.');
    return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
  }

  const isFbLiveDash = u => FB_LIVE_DASH.some(r => r.test(u));

  // bg:6914-6950 — what the response headers say. `headers`: [{name, value}] (webRequest).
  function responseMeta(headers) {
    const meta = { contentType: '', contentLength: null, contentRangeTotal: null, filename: '', supportsRanges: false, contentEncoding: '' };
    for (const { name, value } of headers || []) {
      const n = String(name).toLowerCase();
      const v = String(value || '');
      if (n === 'content-type') meta.contentType = v.toLowerCase().split(';')[0].trim();
      else if (n === 'content-length') { const x = Number(v); if (Number.isFinite(x)) meta.contentLength = x; }
      else if (n === 'content-range') { const m = /bytes \d+-\d+\/(\d+)/i.exec(v); if (m) meta.contentRangeTotal = Number(m[1]); }
      else if (n === 'content-encoding') meta.contentEncoding = v.toLowerCase();
      else if (n === 'accept-ranges') meta.supportsRanges = /bytes/i.test(v);
      else if (n === 'content-disposition') meta.filename = dispositionName(v);
    }
    meta.effectiveSize = meta.contentRangeTotal != null ? meta.contentRangeTotal : meta.contentLength;
    return meta;
  }

  function dispositionName(v) {
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;\n]+)/i.exec(v);
    let raw = star ? star[1] : (/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/i.exec(v) || [])[1] || '';
    raw = raw.trim().replace(/^(['"])(.*)\1$/, '$2');
    try { raw = decodeURIComponent(raw); } catch { /* not encoded */ }
    return raw.replace(/[\\/]/g, '_').trim();
  }

  // bg:5923 Xd() without the sniffing itself. meta: responseMeta() + { method, requestType,
  // frameType, initiator }. minSize: direct files smaller than this are not media (thumbnails,
  // clicks, tiny previews). extendDetection: sniff generic answers (text/plain, octet-stream…).
  // Returns
  //   { type: 'hls' | 'dash' } | { type: 'direct', mediaType: 'video' | 'audio' | 'subs', ext }
  //   | { sniff: true } | { reject: reason } | null (no opinion)
  function classify(url, meta = {}, { minSize = 200 * 1024, extendDetection = true } = {}) {
    if (!url || typeof url !== 'string') return null;
    const ct = meta.contentType || '';
    const fname = meta.filename || '';
    const method = meta.method || 'GET';
    const reqType = meta.requestType || '';
    const isFrameNav = reqType === 'main_frame' || reqType === 'sub_frame';
    const isHtml = ct === 'text/html' || ct === 'application/xhtml+xml';
    const size = Number.isFinite(meta.effectiveSize) ? meta.effectiveSize : null;
    let u = null;
    let pathname = url;
    let search = '';
    try { u = new URL(url); pathname = u.pathname; search = u.search || ''; } catch { /* keep the raw string */ }
    const pathAndQuery = `${pathname}${search}`;
    const ext = extOf(pathname);
    const tooSmall = size !== null && size < minSize;
    if (isFrameNav && isHtml && (MEDIA_EXT.includes(ext) || SUB_EXT.includes(ext))) return null;
    if (ext === 'm3u8' || HLS_MASTER_API.test(pathAndQuery)) return { type: 'hls', reason: 'm3u8-ext' };
    if (ct && /\bmpegurl\b/.test(ct)) return { type: 'hls', reason: 'hls-mime' };
    if (ext === 'mpd') return { type: 'dash', reason: 'mpd-ext' };
    if (ct === 'application/dash+xml') return { type: 'dash', reason: 'dash-mime' };
    if (ext === 'ts' || ct === 'video/mp2t') return null; // the caller's .ts rule decides
    if (SEGMENT_EXT.includes(ext) || DASH_SEGMENT.test(pathname) || INIT_SEGMENT.test(pathname)) return { reject: 'segment' };
    const fext = fname ? extOf(fname) : '';
    if (SUB_EXT.includes(ext)) return { type: 'direct', mediaType: 'subs', ext, reason: 'subtitle-ext' };
    if (MEDIA_EXT.includes(ext)) {
      if (isFbLiveDash(url)) return { reject: 'fb-live-dash' };
      if (tooSmall) return { reject: 'small' };
      return { type: 'direct', mediaType: EXT.AUDIO.includes(ext) && !EXT.VIDEO.includes(ext) ? 'audio' : 'video', ext, reason: 'media-ext' };
    }
    if (fname) {
      if (fext === 'm3u8') return { type: 'hls', reason: 'content-disposition-hls' };
      if (fext === 'mpd') return { type: 'dash', reason: 'content-disposition-dash' };
      if (SUB_EXT.includes(fext)) return { type: 'direct', mediaType: 'subs', ext: fext, reason: 'content-disposition-subtitle' };
      if (MEDIA_EXT.includes(fext)) {
        if (isFbLiveDash(url)) return { reject: 'fb-live-dash' };
        if (tooSmall) return { reject: 'small' };
        return { type: 'direct', mediaType: EXT.AUDIO.includes(fext) && !EXT.VIDEO.includes(fext) ? 'audio' : 'video', ext: fext, reason: 'content-disposition-media' };
      }
    }
    if (u ? SEGMENT_QUERY.test(search) : SEGMENT_QUERY.test(pathAndQuery)) return { reject: 'segment-query' };
    if (ct.startsWith('video/')) return isFbLiveDash(url) ? { reject: 'fb-live-dash' } : tooSmall ? { reject: 'small' } : { type: 'direct', mediaType: 'video', ext: mimeExt(ct), reason: 'video-mime' };
    if (ct.startsWith('audio/')) return isFbLiveDash(url) ? { reject: 'fb-live-dash' } : tooSmall ? { reject: 'small' } : { type: 'direct', mediaType: 'audio', ext: mimeExt(ct), reason: 'audio-mime' };
    if (DIRECT_MIME.has(ct)) return tooSmall ? { reject: 'small' } : { type: 'direct', mediaType: 'video', ext: mimeExt(ct), reason: 'direct-mime' };
    if (SUB_MIME.has(ct)) return { type: 'direct', mediaType: 'subs', ext: '', reason: 'subtitle-mime' };

    // Worth a look at the first bytes?
    const pathHint = MANIFEST_PATH_HINT.test(pathAndQuery);
    const txtHint = MANIFEST_TXT.test(pathAndQuery);
    const jsonHint = MANIFEST_JSON.test(pathAndQuery);
    const hostHint = u ? MANIFEST_HOST_HINT.test(u.hostname) : false;
    const isJson = ct === 'application/json' || /\+json\b/.test(ct);
    const jsonManifest = ct === 'application/json' && jsonHint && (pathHint || hostHint);
    const knownJson = isJson && JSON_MANIFEST_URLS.some(r => r.test(url));
    const knownHost = SNIFF_HOSTS.some(h => (h.url && h.url.test(url)) || (h.initiator && meta.initiator && h.initiator.test(meta.initiator)));
    const iframeImage = !ext && !fname && meta.frameType === 'sub_frame' && SNIFF_TYPES.has(reqType) && ct.startsWith('image/');
    const ranged = meta.supportsRanges === true || Number.isFinite(meta.contentRangeTotal);
    const bigNoExt = !ext && SNIFF_TYPES.has(reqType) && ranged && Number.isFinite(size) && size >= Math.max(minSize, BIG_NO_EXT);
    const iqiyiXml = ext === 'xml' && (ct === 'text/xml' || ct === 'application/xml') && u && /(?:^|\.)iqiyi\.com$/i.test(u.hostname);
    const candidate = knownJson || knownHost || iqiyiXml || (pathHint && !isJson) || txtHint || jsonManifest || bigNoExt || iframeImage;
    if ((candidate && method === 'GET' && !isFrameNav) || (extendDetection && (GENERIC_MIME.has(ct) || candidate) && (method === 'GET' || method === 'HEAD') && !isFrameNav)) {
      return { sniff: true, reason: bigNoExt ? 'big-no-ext' : candidate ? 'hint' : 'generic-mime' };
    }
    return null;
  }

  // bg:5902 Gd() simplified: the file extension a media MIME type stands for
  function mimeExt(ct) {
    const [type, sub = ''] = String(ct || '').toLowerCase().split(';')[0].split('/');
    if (type === 'audio') {
      if (sub === 'mpeg') return 'mp3';
      if (sub === 'wav' || sub === 'x-wav') return 'wav';
      if (sub === 'flac') return 'flac';
      if (sub === 'ogg' || sub === 'vorbis' || sub === 'opus') return 'ogg';
      if (sub === 'webm') return 'webm';
      if (sub.includes('matroska')) return 'mka';
      return 'm4a';
    }
    if (sub.includes('webm')) return 'webm';
    if (sub.includes('matroska') || sub.includes('mkv')) return 'mkv';
    if (sub.includes('ogg')) return 'ogg';
    if (sub.includes('x-flv')) return 'flv';
    return 'mp4';
  }

  // bg:5974 Fw() — what the first bytes (up to 4 KB) are
  function sniff(bytes) {
    const r = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (!r.length) return null;
    let dec = 'utf-8';
    let skip = 0;
    if (r[0] === 0xff && r[1] === 0xfe) dec = 'utf-16le';
    else if (r[0] === 0xfe && r[1] === 0xff) dec = 'utf-16be';
    else if (r[0] === 0xef && r[1] === 0xbb && r[2] === 0xbf) skip = 3;
    const textOf = (enc) => { try { return new TextDecoder(enc).decode(r.slice(skip, Math.min(512 + skip, r.length))); } catch { return ''; } };
    const look = (t) => {
      const l = t.replace(/^﻿/, '').trimStart().toLowerCase();
      if (l.includes('#extm3u')) return { type: 'hls', reason: 'sniff-hls' };
      if (l.includes('<mpd')) return { type: 'dash', reason: 'sniff-dash' };
      if (l.includes('webvtt')) return { type: 'direct', mediaType: 'subs', ext: 'vtt', reason: 'sniff-vtt' };
      if (/\d+\s*\r?\n(?:\d{2}:)?\d{2}:\d{2}[:.,]\d{2,3}\s+-->\s+(?:\d{2}:)?\d{2}:\d{2}[:.,]\d{2,3}/.test(t)) return { type: 'direct', mediaType: 'subs', ext: 'srt', reason: 'sniff-srt' };
      if (l.includes('xmlns="http://www.w3.org/ns/ttml"') || l.includes('xmlns:tts=')) return { type: 'direct', mediaType: 'subs', ext: 'ttml', reason: 'sniff-ttml' };
      if (/<dia\b[^>]*>[\s\S]*?<st\b[^>]*>\s*\d+\s*<\/st\s*>[\s\S]*?<et\b[^>]*>\s*\d+\s*<\/et\s*>[\s\S]*?<sub\b[^>]*>[\s\S]*?<\/sub\s*>[\s\S]*?<\/dia\s*>/i.test(t)) {
        return { type: 'direct', mediaType: 'subs', ext: 'vtt', reason: 'sniff-iqiyi-xml', conversionFrom: 'iqiyi-xml' };
      }
      return null;
    };
    let text = textOf(dec);
    let found = look(text);
    if (found) return found;
    const head = r.slice(skip, Math.min(512 + skip, r.length));
    if (dec === 'utf-8' && head.filter(b => b === 0).length > head.length * 0.1) {
      found = look(textOf('utf-16le'));
      if (found) return found;
    } else if (dec === 'utf-8' && text.includes('�')) {
      found = look(textOf('windows-1252'));
      if (found) return found;
    }
    if (r.length >= 8 && r[4] === 0x66 && r[5] === 0x74 && r[6] === 0x79 && r[7] === 0x70) return { type: 'direct', mediaType: 'video', ext: 'mp4', reason: 'sniff-mp4' };
    if (r[0] === 0x4f && r[1] === 0x67 && r[2] === 0x67 && r[3] === 0x53) return { type: 'direct', mediaType: 'audio', ext: 'ogg', reason: 'sniff-ogg' };
    let z = 0;
    while (z < Math.min(r.length, 512) && r[z] === 0) z++;
    if (r[z] === 0x49 && r[z + 1] === 0x44 && r[z + 2] === 0x33) return { type: 'direct', mediaType: 'audio', ext: 'mp3', reason: 'sniff-mp3' };
    if (r[z] === 0xff && (r[z + 1] & 0xe0) === 0xe0) return { type: 'direct', mediaType: 'audio', ext: 'mp3', reason: 'sniff-mp3-frame' };
    if (r[0] === 0x66 && r[1] === 0x4c && r[2] === 0x61 && r[3] === 0x43) return { type: 'direct', mediaType: 'audio', ext: 'flac', reason: 'sniff-flac' };
    if (r[0] === 0x46 && r[1] === 0x4c && r[2] === 0x56) return { type: 'direct', mediaType: 'video', ext: 'flv', reason: 'sniff-flv' };
    if (r[0] === 0x52 && r[1] === 0x49 && r[2] === 0x46 && r[3] === 0x46 && r[8] === 0x57 && r[9] === 0x41 && r[10] === 0x56 && r[11] === 0x45) return { type: 'direct', mediaType: 'audio', ext: 'wav', reason: 'sniff-wav' };
    if (r[0] === 0x1a && r[1] === 0x45 && r[2] === 0xdf && r[3] === 0xa3) return { type: 'direct', mediaType: 'video', ext: 'webm', reason: 'sniff-webm' };
    return null;
  }

  // bg:245 F() — the address used to tell streams apart: tracking parameters, byte ranges and
  // LL-HLS part parameters do not make another stream
  const DROP_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'msclkid',
    'bytestart', 'byteend', 'bytes', '_HLS_part', '_HLS_msn', '_HLS_skip'];
  function normalizeUrl(url) {
    if (!url) return url;
    if (typeof url === 'string' && url.startsWith('data:')) return null;
    try {
      const t = new URL(url);
      t.hash = '';
      if (t.hostname === 'streaming.disk.yandex.net' && t.pathname.startsWith('/hls/')) { t.search = ''; return t.toString(); }
      const drop = DROP_PARAMS.slice();
      if (t.hostname.includes('.okcdn.') || t.hostname.includes('.vkuser.')) drop.push('offset_p');
      for (const p of drop) t.searchParams.delete(p);
      return t.toString();
    } catch {
      return url;
    }
  }

  // bg:9345 PS / NS() — request headers worth replaying (plus every x-* header)
  const KEEP_HEADERS = ['origin', 'referer', 'user-agent', 'cookie', 'accept', 'accept-language', 'content-type', 'authorization',
    'proxy-authorization', 'vet', 'vpsid', 'vst', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-storage-access',
    'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform'];
  // Not replayed through declarativeNetRequest (the browser sets them, or they describe the
  // request rather than the access): sec-*, accept*, content-type, the four handled on their own
  const NOT_REPLAYED = /^(sec-|accept|content-type$|origin$|referer$|user-agent$|cookie$)/;
  // Headers that carry the user's login: only forwarded with "Forward cookies and login headers"
  const CREDENTIAL = /^(authorization|proxy-authorization)$|^x-.*(auth|token|session|key|sign|csrf|xsrf|jwt|bearer)/;
  const keepHeader = n => KEEP_HEADERS.includes(n) || n.startsWith('x-');
  // [{name,value}] → { name: value } of the headers to replay besides Referer/Origin/UA/Cookie
  function extraHeaders(requestHeaders, { credentials = false } = {}) {
    const out = {};
    for (const { name, value } of requestHeaders || []) {
      const n = String(name).toLowerCase();
      if (!keepHeader(n) || NOT_REPLAYED.test(n)) continue;
      if (CREDENTIAL.test(n) && !credentials) continue;
      out[n] = value;
    }
    return out;
  }

  // bg:4355 Ds() — encryption and DRM of an HLS playlist
  const DRM_KEYFORMATS = ['com.apple.streamingkeydelivery', 'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed', '9a04f079-9840-4286-ab92-e65be0885f95'];
  function hlsEncryption(text, base) {
    let isEncrypted = false;
    let encryptionType = null;
    let isDrm = false;
    let keyUrl = null;
    for (const line of String(text || '').split(/\r?\n/)) {
      const l = line.trim().toLowerCase();
      if (!l.startsWith('#ext-x-key:') && !l.startsWith('#ext-x-session-key:')) continue;
      const m = /method=([^,]+)/.exec(l);
      const method = m ? m[1].replace(/"/g, '') : null;
      if (method && method !== 'none') { isEncrypted = true; if (!encryptionType) encryptionType = method; }
      const uri = (/URI="([^"]+)"/.exec(line) || [])[1] || null;
      if (!keyUrl && uri) { try { keyUrl = base ? new URL(uri, base).href : uri; } catch { keyUrl = uri; } }
      const fmt = ((/keyformat="([^"]+)"/i.exec(line) || [])[1] || '').toLowerCase();
      if (DRM_KEYFORMATS.some(k => fmt.includes(k))) isDrm = true;
    }
    return { isEncrypted, encryptionType, isDrm, keyUrl };
  }

  // bg:3 pi + bg:4683 — DRM systems by ContentProtection scheme UUID
  const DRM_UUIDS = {
    'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed': 'widevine', '9a04f079-9840-4286-ab92-e65be0885f95': 'playready',
    '94ce86fb-07ff-4f43-adb8-93d2fa968ca2': 'fairplay', '5e629af5-38da-4063-8977-97ffbd9902d4': 'marlin',
    'f239e769-efa3-4850-9c16-a903c6932efb': 'adobe-primetime', '279fe473-512c-48fe-ade8-d176fee6b40f': 'arris-titanium',
    '3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c': 'chinadrm', '644fe7b5-260f-4fad-949a-0762ffb054b4': 'cmla-oma-drm',
    '37c33258-7b99-4c7e-b15d-19af74482154': 'commscope-titanium-v3', '45d481cb-8fe0-49c0-ada9-ab2d2455b2f2': 'corecrypt',
    'dcf4e3e3-62f1-5818-7ba6-0a6fe33ff3dd': 'digicap-smartxess', '35bf197b-530e-42d7-8b65-1b4bf415070f': 'divx-drm-series-5',
    '80a6be7e-1448-4c37-9e70-d5aebe04c8d2': 'irdeto', '6a99532d-869f-5922-9a91-113ab7b1e2f3': 'mobitv-drm',
    'adb41c24-2dbf-4a6d-958b-4457c0d27b95': 'nagra-mediaaccess-prm', '1f83e1e8-6ee9-4f0d-ba2f-5ec4e3ed1a66': 'securemedia',
    '992c46e6-c437-4899-b6a0-50fa91ad0e39': 'securemedia-steelknot', 'a68129d3-575b-4f1a-9cba-3223846cf7c3': 'synamedia-videoguard',
    'aa11967f-cc01-4a4a-8e99-c5d3dddfea2d': 'unitend-drm', '9a27dd82-fde2-4725-8cbc-4234aa06ec09': 'verimatrix-vcas',
    'b4413586-c58c-ffb0-94a5-d4896c1af6c3': 'viaccess-orca-drm', '793b7956-9f94-4946-a942-23e7ef7e44b4': 'visioncrypt',
    '6dd8b3c3-45f4-4a68-bf3a-64168d01a4a6': 'abv-drm', '616c7469-6361-7374-2d50-726f74656374': 'alticast'
  };
  const CLEARKEY = 'e2719d58-a985-b3c9-781a-b030af78d30e';
  function mpdProtection(text) {
    const a = String(text || '');
    const p = a.toLowerCase();
    const isEncrypted = /<ContentProtection\b/i.test(a) || /\bcenc:default_KID\s*=/i.test(a) || /<cenc:pssh\b/i.test(a) || p.includes('urn:mpeg:dash:mp4protection:2011');
    const uuid = Object.keys(DRM_UUIDS).find(k => p.includes(`urn:uuid:${k}`));
    const clearKey = p.includes(`urn:uuid:${CLEARKEY}`);
    return { isEncrypted: isEncrypted || clearKey, isDrm: !!uuid, encryptionType: uuid ? DRM_UUIDS[uuid] : clearKey ? 'clearkey' : isEncrypted ? 'cenc' : null };
  }

  root.DetectRules = { EXT, extOf, responseMeta, dispositionName, classify, mimeExt, sniff, normalizeUrl, extraHeaders, keepHeader, hlsEncryption, mpdProtection, DRM_UUIDS };
})(typeof globalThis !== 'undefined' ? globalThis : this);
