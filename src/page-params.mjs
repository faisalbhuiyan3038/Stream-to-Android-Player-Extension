// Reads what a web-player page should play from its own location.
//   player.html?url=<encoded>&subs=<json>   opened by the extension (buttons, popup, menu)
//   player.html#https://cdn/x.m3u8          a direct link the user navigated to, redirected here by a
//                                           declarativeNetRequest rule (a regexSubstitution cannot
//                                           percent-encode, so the raw URL goes into the fragment)

export function getVideoUrl(loc) {
  const fromQuery = new URLSearchParams(loc.search || '').get('url');
  if (fromQuery) return fromQuery;
  const hash = String(loc.hash || '').replace(/^#/, '');
  if (/^https?:\/\//i.test(hash)) return hash;
  try {
    const decoded = decodeURIComponent(hash);
    if (/^https?:\/\//i.test(decoded)) return decoded;
  } catch { /* not encoded */ }
  return '';
}

// Display title (cleaned page title) passed as ?title=
export function getTitle(loc) {
  return (new URLSearchParams(loc.search || '').get('title') || '').trim().slice(0, 200);
}

// Quality picked in the stream list (?vh=720): the extension opens the master playlist when the
// picked variant has its sound in a separate audio playlist, and the player starts at this height.
export function getPreferredHeight(loc) {
  const vh = parseInt(new URLSearchParams(loc.search || '').get('vh') || '', 10);
  return vh > 0 && vh < 10000 ? vh : 0;
}

export function getSubtitleList(loc) {
  try {
    const list = JSON.parse(new URLSearchParams(loc.search || '').get('subs') || '[]');
    return Array.isArray(list) ? list.filter(s => s && typeof s.url === 'string') : [];
  } catch (e) {
    console.warn('Ignoring malformed subs parameter:', e);
    return [];
  }
}

// A manifest the extension holds as text (found inside a page, rewritten, or with its key put in):
// ?inline=<id>. The page's `url` stays the stream's address (titles, resume, cache keys); what
// the engine loads is a blob: URL of the text, asked for from the background.
export function getInlineId(loc) {
  const id = new URLSearchParams(loc.search || '').get('inline') || '';
  return /^[\w-]{1,64}$/.test(id) ? id : '';
}

const inlineUrls = new Map();
export async function loadableUrl(loc, url) {
  const id = getInlineId(loc);
  if (!id) return url;
  if (inlineUrls.has(id)) return inlineUrls.get(id);
  const api = globalThis.browser || globalThis.chrome;
  const r = await api.runtime.sendMessage({ type: 'getInlineManifest', id });
  if (!r || typeof r.text !== 'string') throw new Error('The stream description is gone (open it again from the page)');
  const blobUrl = URL.createObjectURL(new Blob([r.text], { type: r.mime || manifestMime(url) }));
  inlineUrls.set(id, blobUrl);
  return blobUrl;
}

export const manifestMime = url => (/\.mpd(?:[?#]|$)/i.test(url) ? 'application/dash+xml' : 'application/x-mpegurl');
// the MIME type to give Shaka with an inline manifest (a blob: URL has no extension)
export const inlineMime = (loc, url) => (getInlineId(loc) ? manifestMime(url) : undefined);
