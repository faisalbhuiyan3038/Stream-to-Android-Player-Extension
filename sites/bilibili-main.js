// Ported from vid-downloader (the author's download extension), content/bilibili-main.js.
(() => {
  let l = null, e = 0;
  function u() {
    var i, r, s;
    let n = (i = window.__playinfo__) == null ? void 0 : i.data;
    if (n != null) return n;
    let t = (s = (r = window.__initialState) == null ? void 0 : r.player) == null ? void 0 : s.playUrl;
    return (t == null ? void 0 : t.value) ?? (t == null ? void 0 : t._value) ?? (t == null ? void 0 : t._rawValue) ?? null;
  }
  function c() {
    let n = u();
    if (n === null || !(n != null && n.dash) || typeof n.dash != "object") return false;
    let t;
    try {
      t = JSON.stringify(n);
    } catch {
      return false;
    }
    try {
      let i = JSON.parse(t);
      return window.postMessage({ source: "mvd-bilibili-main", type: "bilibili-page-state", payload: i, pageUrl: window.location.href, pageTitle: document.title }, window.location.origin), true;
    } catch {
      return false;
    }
  }
  function o() {
    l !== null && clearTimeout(l), l = null, e = 0;
  }
  function a() {
    if (l = null, c()) {
      o();
      return;
    }
    if (Date.now() >= e) {
      o();
      return;
    }
    l = setTimeout(a, 250);
  }
  function d() {
    o(), e = Date.now() + 1e4, a();
  }
  d();
})();
