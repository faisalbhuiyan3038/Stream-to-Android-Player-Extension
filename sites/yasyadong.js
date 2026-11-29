// Ported from vid-downloader (the author's download extension), content/yasyadong.js plus its
// injection (bg:9229, webNavigation.onCommitted → executeScript MAIN): here one document_start
// content script on every page that does nothing unless the host is yasyadong<N>.tv /
// yaskorea<N>.tv, then injects the page-world hook (sites/yasyadong-main.js).
(() => {
  if (!/^(?:www\.)?(?:yasyadong|yaskorea)\d+\.tv$/i.test(location.hostname)) return;
  const api = globalThis.browser || globalThis.chrome;
  if (window.__mvdYasyadongBridge) return;
  window.__mvdYasyadongBridge = true;
  window.addEventListener('message', (a) => {
    if (a.source !== window || a.origin !== window.location.origin || !a.data || a.data.source !== 'mvd-yasyadong') return;
    api.runtime.sendMessage({ command: 'yasyadong-envelope', id: a.data.id, manifest: a.data.manifest, key: a.data.key, pageTitle: document.title }).catch(() => {});
  });
  const s = document.createElement('script');
  s.src = api.runtime.getURL('sites/yasyadong-main.js');
  s.onload = () => s.remove();
  (document.head || document.documentElement).appendChild(s);
})();
