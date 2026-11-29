// Ported from vid-downloader (the author's download extension), content/iqiyi-content.js.
(() => {
  window.addEventListener("message", (a) => {
    var i;
    a.source !== window || ((i = a.data) == null ? void 0 : i.source) !== "mvd-iqiyi-main" || a.data.type !== "iqiyi-playerdata" || (globalThis.browser || globalThis.chrome).runtime.sendMessage({ command: "iqiyi-playerdata", payload: a.data.payload, pageUrl: window.location.href, pageTitle: document.title });
  });
  let e = document.createElement("script");
  e.src = (globalThis.browser || globalThis.chrome).runtime.getURL("sites/iqiyi-main.js"), e.onload = () => e.remove(), (document.head || document.documentElement).appendChild(e);
})();
