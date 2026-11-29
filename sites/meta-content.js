// Ported from vid-downloader (the author's download extension), content/meta-content.js.
(function() {
  let c = "settings", m = ["dash_manifest", "manifest_xml", "dash_manifest_xml_string", "video_dash_manifest", "browser_native_", "progressive_url", "hls_playlist"], v = /* @__PURE__ */ new Set(["dash_manifest", "manifest_xml", "dash_manifest_xml_string", "video_dash_manifest"]), _ = { dash_manifest_url: "dash", manifest_url: "dash", hd_src: "direct", sd_src: "direct", browser_native_hd_url: "direct", browser_native_sd_url: "direct", progressive_url: "direct", playable_url_quality_hd: "direct", playable_url: "direct", hls_playlist_url: "hls" }, b = 300, f = null, s = null, l = null, o = true;
  (globalThis.browser || globalThis.chrome).storage.local.get([c]).then((r) => {
    u(!(r && r[c] && r[c].enabled === false), "init");
  }, () => u(true, "storage-error")), (globalThis.browser || globalThis.chrome).storage.onChanged.addListener((r, t) => {
    t !== "local" || !r[c] || u(!(r[c].newValue && r[c].newValue.enabled === false), "storage");
  });
  function u(r, t) {
    let e = r === true;
    if (!(o === e && e === !!l)) {
      if (o = e, !o) {
        f = null, s && (s.abort(), s = null), l && (clearInterval(l), l = null);
        return;
      }
      f = null, E();
    }
  }
  function E() {
    if (l) return;
    let r = () => {
      if (!o) return;
      let t = window.location.href;
      !t || t === f || (f = t, s && s.abort(), s = new AbortController(), S(t, s.signal));
    };
    l = setInterval(r, b), r();
  }
  async function S(r, t) {
    if (o) {
      `${r}`;
      try {
        let e = await fetch(r, { method: "GET", credentials: "same-origin", headers: { Accept: "text/html" }, signal: t });
        if (!e.ok) {
          `${e.status}${e.statusText}`;
          return;
        }
        let n = await e.text();
        if (!o) return;
        w(n, "META_HTML_Fetch", r);
      } catch (e) {
        if ((e == null ? void 0 : e.name) === "AbortError") return;
      }
    }
  }
  function w(r, t, e = null) {
    if (!o) return;
    let n = A(r);
    if (!n.length) {
      `${t}`;
      return;
    }
    `${t}${n.length}`;
    for (let i of n) (globalThis.browser || globalThis.chrome).runtime.sendMessage({ command: "meta-stream-detected", stream: i, source: t, pageUrl: e || window.location.href, pageTitle: document.title }).catch(() => {
    });
  }
  function A(r) {
    if (typeof r != "string" || !r) return [];
    if (!p(r, m)) return [];
    let t = /* @__PURE__ */ new Map(), e = M(r);
    for (let n of e) {
      if (!p(n, m)) continue;
      let i = T(n);
      i && d(i, t);
    }
    return Array.from(t.values());
  }
  function d(r, t) {
    if (r) {
      if (Array.isArray(r)) {
        for (let e of r) d(e, t);
        return;
      }
      if (typeof r == "object") for (let [e, n] of Object.entries(r)) {
        if (v.has(e) && typeof n == "string" && n && g(t, n), (e === "progressive_urls" || e === "progressiveUrls") && Array.isArray(n)) for (let i of n) !i || typeof i != "object" || typeof i.progressive_url != "string" || !i.progressive_url || h(t, i.progressive_url, "direct");
        if (e === "video_versions" && Array.isArray(n)) for (let i of n) !i || typeof i != "object" || typeof i.url != "string" || !i.url || h(t, i.url, "direct");
        _[e] && typeof n == "string" && n && h(t, n, _[e]), n && typeof n == "object" && d(n, t);
      }
    }
  }
  function g(r, t) {
    if (typeof t != "string") return;
    let e = t.trim();
    if (!e) return;
    let n = x(e), i = y(n), a = i || n;
    r.has(a) || r.set(a, { url: n, normalizedUrl: i, type: "dash", manifestContent: e });
  }
  function x(r) {
    let t = 0;
    for (let e = 0; e < r.length; e += 1) {
      let n = r.charCodeAt(e);
      t = (t << 5) - t + n, t &= t;
    }
    return `mvd-inline://dash/${Math.abs(t).toString(16).substring(0, 8) || "0"}.mpd`;
  }
  function h(r, t, e) {
    if (typeof t != "string") return;
    let n = t.trim();
    if (!n) return;
    if (e === "dash" && n.startsWith("<")) {
      g(r, n);
      return;
    }
    let i = y(n), a = i || n;
    r.has(a) || r.set(a, { url: n, normalizedUrl: i, type: e });
  }
  function M(r) {
    let t = [], e = /<script\b[^>]*>([\s\S]*?)<\/script>/gi, n;
    for (; (n = e.exec(r)) !== null; ) n[1] && t.push(n[1]);
    return t;
  }
  function T(r) {
    if (typeof r != "string") return null;
    let t = r.trim();
    if (!t) return null;
    let e = t.startsWith("for (;;);") ? t.slice(9).trim() : t;
    if (!(e.startsWith("{") || e.startsWith("["))) return null;
    try {
      return JSON.parse(e);
    } catch {
      return null;
    }
  }
  function p(r, t) {
    if (typeof r != "string" || !r) return false;
    for (let e of t) if (r.includes(e)) return true;
    return false;
  }
  function y(r) {
    if (typeof r != "string") return null;
    let t = r.trim();
    if (!t || t.startsWith("data:")) return null;
    try {
      let e = new URL(t, window.location.href);
      return e.hash = "", e.toString();
    } catch {
      return null;
    }
  }
})();
