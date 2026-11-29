// Ported from vid-downloader (the author's download extension), content/yasyadong-main.js.
(() => {
  var o;
  if (window.__mvdYasyadongObserver) return;
  let n = (o = window.crypto) == null ? void 0 : o.subtle;
  if (!n) return;
  window.__mvdYasyadongObserver = true;
  let y = n.decrypt;
  n.decrypt = function(...s) {
    var i;
    let e = Reflect.apply(y, this, s);
    try {
      if (((i = s[0]) == null ? void 0 : i.name) !== "AES-GCM") return e;
    } catch {
      return e;
    }
    return e.then((c) => {
      var a;
      try {
        if (c.byteLength > 4 * 1024 * 1024) return;
        let r = (a = JSON.parse(new TextDecoder().decode(c))) == null ? void 0 : a.items;
        if (!r || typeof r != "object" || Array.isArray(r)) return;
        for (let [d, t] of Object.entries(r)) !/^[0-9a-f]{32}$/i.test(d) || typeof (t == null ? void 0 : t.m) != "string" || !t.m.startsWith("#EXTM3U") || window.postMessage({ source: "mvd-yasyadong", id: d.toUpperCase(), manifest: t.m, key: t.k || null }, window.location.origin);
      } catch {
      }
    }, () => {
    }).catch(() => {
    }), e;
  };
})();
