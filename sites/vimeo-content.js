// Ported from vid-downloader (the author's download extension), content/vimeo-content.js.
(() => {
  if (window.location.hostname !== "player.vimeo.com" || !/^\/video\/\d+(?:\/|$)/.test(window.location.pathname)) return;
  window.addEventListener("message", (e) => {
    var i;
    e.source !== window || ((i = e.data) == null ? void 0 : i.source) !== "mvd-vimeo-main" || e.data.type !== "vimeo-player-config" || (globalThis.browser || globalThis.chrome).runtime.sendMessage({ command: "vimeo-player-config", payload: e.data.payload, playerUrl: window.location.href, pageTitle: e.data.title || document.title });
  });
  let o = document.createElement("script");
  o.src = (globalThis.browser || globalThis.chrome).runtime.getURL("sites/vimeo-main.js"), o.onload = () => {
    o.remove(), window.postMessage({ source: "mvd-vimeo-bridge", type: "vimeo-request-config" }, window.location.origin);
  }, (document.head || document.documentElement).appendChild(o);
})();
