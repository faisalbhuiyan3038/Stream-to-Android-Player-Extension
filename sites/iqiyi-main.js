// Ported from vid-downloader (the author's download extension), content/iqiyi-main.js.
(() => {
  if (!/\/play\//.test(window.location.href)) return;
  let d = 250, u = Date.now() + 1e4;
  function y() {
    var i, s, e, l;
    let a = (s = (i = window.__playerdata__) == null ? void 0 : i.__dash) == null ? void 0 : s.data, o = (e = a == null ? void 0 : a.program) == null ? void 0 : e.video, n = Array.isArray(o) ? o.find((r) => typeof (r == null ? void 0 : r.m3u8) == "string" && r.m3u8.trim()) : null;
    if (!n) return false;
    try {
      let r = { __dash: { data: { dstl: a.dstl, program: { video: [{ m3u8: n.m3u8 }], stl: Array.isArray((l = a.program) == null ? void 0 : l.stl) ? a.program.stl.map(({ _name: p, srt: c, webvtt: f }) => ({ _name: p, srt: c, webvtt: f })) : [] } } } };
      return window.postMessage({ source: "mvd-iqiyi-main", type: "iqiyi-playerdata", payload: r }, window.location.origin), true;
    } catch {
      return false;
    }
  }
  function t() {
    y() || Date.now() >= u || setTimeout(t, d);
  }
  t();
})();
