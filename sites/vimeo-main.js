// Ported from vid-downloader (the author's download extension), content/vimeo-main.js.
(() => {
  if (window.location.hostname !== "player.vimeo.com" || !/^\/video\/(\d+)(?:\/|$)/.test(window.location.pathname)) return;
  let d = [0, 25, 50, 100, 200, 400, 800, 1200, 2e3, 3e3, 5e3], o = null, s = 0, r = false;
  function g() {
    var e, u, i;
    let l = window.playerConfig, t = ((e = l == null ? void 0 : l.video) == null ? void 0 : e.files) || ((u = l == null ? void 0 : l.request) == null ? void 0 : u.files);
    return !l || typeof l != "object" || !((i = l.video) != null && i.id) || !t || typeof t != "object" ? null : l;
  }
  function f(l) {
    if (!l || typeof l != "object") return null;
    let t = typeof l.url == "string" && /^https?:\/\//i.test(l.url) ? l.url : null;
    if (!l.cdns || typeof l.cdns != "object") return t ? { url: t } : null;
    let e = {};
    for (let [u, i] of Object.entries(l.cdns)) typeof (i == null ? void 0 : i.url) != "string" && typeof (i == null ? void 0 : i.avc_url) != "string" || (e[u] = { url: i.url || null, avcUrl: i.avc_url || null });
    return t || Object.keys(e).length > 0 ? { ...t ? { url: t } : {}, defaultCdn: l.default_cdn || null, cdns: e } : null;
  }
  function v(l) {
    var h;
    if (r) return true;
    if (!l) return false;
    let t = l.request || {}, e = l.video || {}, u = e.files || t.files || {}, i = { video: { id: e.id, title: e.title || null, duration: e.duration, width: e.width || e.video_width || null, height: e.height || e.video_height || null, fps: e.fps || null, thumbnailUrl: e.thumbnail_url || e.thumbnail || ((h = e.thumbs) == null ? void 0 : h.base) || null, liveEvent: e.live_event || null }, files: { hls: f(u.hls), dash: f(u.dash) }, textTracks: Array.isArray(t.text_tracks) ? t.text_tracks.flatMap((n) => typeof (n == null ? void 0 : n.url) != "string" || !/^https?:\/\//i.test(n.url) ? [] : [{ id: n.id || null, lang: n.lang || null, label: n.label || null, kind: n.kind || null, url: n.url }]) : [] };
    return !i.files.hls && !i.files.dash && i.textTracks.length === 0 ? false : (r = true, window.postMessage({ source: "mvd-vimeo-main", type: "vimeo-player-config", payload: i, title: e.title || null }, window.location.origin), true);
  }
  function m() {
    o !== null && clearTimeout(o), o = null, s = 0;
  }
  function a() {
    if (o = null, v(g())) {
      m();
      return;
    }
    s >= d.length || (o = setTimeout(a, d[s++]));
  }
  function c() {
    r || o !== null || (s = 0, a());
  }
  window.addEventListener("message", (l) => {
    var t;
    l.source === window && ((t = l.data) == null ? void 0 : t.source) === "mvd-vimeo-bridge" && l.data.type === "vimeo-request-config" && c();
  }), c();
})();
