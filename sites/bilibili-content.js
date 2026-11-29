// Ported from vid-downloader (the author's download extension), content/bilibili-content.js.
(() => {
  if (window.top !== window) return;
  let a = document.createElement("script");
  a.src = (globalThis.browser || globalThis.chrome).runtime.getURL("sites/bilibili-main.js"), a.onload = () => a.remove(), (document.head || document.documentElement).appendChild(a), window.addEventListener("message", (e) => {
    var i;
    e.source !== window || ((i = e.data) == null ? void 0 : i.source) !== "mvd-bilibili-main" || e.data.type !== "bilibili-page-state" || (globalThis.browser || globalThis.chrome).runtime.sendMessage({ command: "bilibili-page-state", payload: e.data.payload, pageUrl: e.data.pageUrl, pageTitle: e.data.pageTitle });
  });
})();
