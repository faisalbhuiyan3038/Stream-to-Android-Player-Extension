/* Smart naming: name streams by rules, from vid-downloader (bg:4735-4930).
 *
 * A rule matches when the page address contains one of its `urls` (the longest match wins).
 * Its `template` ("{pageTitle}", "{course} - {lesson}") is filled with built-in variables
 * (pageTitle, pageUrl, filename, timeNow, dateToday, hostname, pageSlug, mediaSlug) and the
 * rule's own variables, each a list of sources tried in order: a CSS selector read in the
 * page ({type:'selector', value, mode:'text'|'attr', attrName}; "document.title" = the
 * title), a fixed text ({type:'static'}) or a query parameter of the page or media address
 * ({type:'query', source:'pageUrl'|'mediaUrl', value}). Then the transforms run (up to 3
 * find/replace substitutions, a case mode) and the name is cut to `maxLength` characters.
 *
 * This extension's own title (StreamShared.cleanPageTitle) stays the name unless a rule
 * matches or the default rule was changed from vid-downloader's "{pageTitle}"; a title the
 * site's own data gives (Vimeo, Telegram, …) is never replaced.
 *
 * Classic script: Chromium importScripts('smart-naming.js'), Firefox background.scripts.
 * Exposes globalThis.SmartNaming. Rules are stored as `smartNamingRules` in storage.local,
 * in vid-downloader's format (version 8), so its exported rules work here as they are.
 */
(function () {
  'use strict';

  const DEFAULT_TRANSFORMS = { caseMode: 'none', substitutions: [] };
  const CASE_MODES = ['none', 'capitalize', 'lowercase', 'uppercase', 'titlecase'];
  const MAX_SUBSTITUTIONS = 3;
  const DEFAULT_CONFIG = {
    version: 8,
    defaultRule: { template: '{pageTitle}', maxLength: 240, delay: 0, vars: {}, transforms: DEFAULT_TRANSFORMS },
    rules: []
  };
  const SOURCE_TYPES = new Set(['selector', 'static', 'query']);

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // bg:4736 Ao()
  function normalizeTransforms(t) {
    const out = { ...DEFAULT_TRANSFORMS, ...(t && typeof t === 'object' ? t : {}) };
    out.caseMode = CASE_MODES.includes(out.caseMode) ? out.caseMode : DEFAULT_TRANSFORMS.caseMode;
    out.substitutions = (Array.isArray(t && t.substitutions) ? t.substitutions : [])
      .filter(s => s && typeof s.find === 'string' && s.find.length > 0)
      .slice(0, MAX_SUBSTITUTIONS)
      .map(s => ({ find: s.find, replace: typeof s.replace === 'string' ? s.replace : '', regex: !!s.regex, caseSensitive: !!s.caseSensitive }));
    return out;
  }

  // bg:4743 Dy()
  function applyTransforms(text, transforms) {
    let s = String(text || '');
    const t = normalizeTransforms(transforms);
    for (const sub of t.substitutions) {
      try {
        s = s.replace(new RegExp(sub.regex ? sub.find : escapeRegExp(sub.find), sub.caseSensitive ? 'g' : 'gi'), sub.replace || '');
      } catch { /* a broken pattern is skipped */ }
    }
    switch (t.caseMode) {
      case 'lowercase': return s.toLowerCase();
      case 'uppercase': return s.toUpperCase();
      case 'capitalize': return s.toLowerCase().replace(/\p{L}/u, c => c.toUpperCase());
      case 'titlecase': return s.toLowerCase().replace(/\b\p{L}/gu, c => c.toUpperCase());
      default: return s;
    }
  }

  // bg:4756 od(): fills in defaults, drops unknown variable sources
  function normalizeConfig(c) {
    const cfg = c && typeof c === 'object' && !Array.isArray(c) ? c : {};
    const old = cfg.version < 6;
    const fixRule = (r) => {
      const out = { ...r };
      if (r.vars && typeof r.vars === 'object') {
        out.vars = { ...r.vars };
        if (old) { delete out.vars.pageTitle; delete out.vars.hostname; }
        for (const [k, v] of Object.entries(out.vars)) {
          if (!Array.isArray(v)) continue;
          const kept = v.filter(src => src && SOURCE_TYPES.has(src.type));
          if (kept.length) out.vars[k] = kept; else delete out.vars[k];
        }
      }
      if (r.transforms !== undefined) out.transforms = normalizeTransforms(r.transforms);
      return out;
    };
    return {
      ...DEFAULT_CONFIG,
      ...cfg,
      version: Number.isInteger(cfg.version) && cfg.version > DEFAULT_CONFIG.version ? cfg.version : DEFAULT_CONFIG.version,
      defaultRule: fixRule({ ...DEFAULT_CONFIG.defaultRule, ...cfg.defaultRule }),
      rules: Array.isArray(cfg.rules)
        ? cfg.rules.filter(r => r && typeof r === 'object' && !Array.isArray(r)).map(fixRule)
        : []
    };
  }

  // bg:4787 nd(): the rule for a page; `matched` = a user rule (not the default one)
  function pickRule(config, pageUrl) {
    const cfg = config || DEFAULT_CONFIG;
    let best = null;
    let bestLen = -1;
    for (const rule of cfg.rules) {
      if (rule.disabled || rule._unsaved) continue;
      for (const u of rule.urls || []) {
        if (u && u.length > bestLen && String(pageUrl || '').includes(u)) { bestLen = u.length; best = rule; }
      }
    }
    const baseVars = cfg.defaultRule.vars || {};
    const rule = best ? { ...best } : { ...cfg.defaultRule };
    rule.vars = best ? { ...baseVars, ...best.vars } : baseVars;
    rule.transforms = normalizeTransforms(best ? best.transforms : cfg.defaultRule.transforms);
    rule.matched = !!best;
    return rule;
  }

  // The default rule still does what this extension does anyway: keep its own title
  function isDefaultUnchanged(config) {
    const d = (config || DEFAULT_CONFIG).defaultRule;
    const t = normalizeTransforms(d.transforms);
    return (d.template || '{pageTitle}') === '{pageTitle}' && t.caseMode === 'none' && !t.substitutions.length &&
      !Object.keys(d.vars || {}).length && !(d.maxLength > 0 && d.maxLength < 240);
  }

  // Whether smart naming changes anything on this page
  function applies(config, pageUrl) {
    return pickRule(config, pageUrl).matched || !isDefaultUnchanged(config);
  }

  const cut = (s, max) => {
    const chars = Array.from(String(s).replace(/\s+/g, ' ').trim());
    return (chars.length > max ? chars.slice(0, max).join('').trimEnd() : chars.join(''));
  };

  // bg:4795 Ly(): the name of one stream. page = { values } from collectValues;
  // stream = { url, pageUrl, pageTitle, fileName }
  function buildName(page, stream, rule, now = new Date()) {
    const builtIn = {
      pageTitle: stream.pageTitle || '',
      pageUrl: stream.pageUrl || '',
      filename: stream.fileName || '',
      timeNow: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }).replace(':', '-'),
      dateToday: now.toISOString().split('T')[0],
      hostname: '',
      pageSlug: '',
      mediaSlug: ''
    };
    try {
      if (builtIn.pageUrl) {
        const u = new URL(builtIn.pageUrl);
        builtIn.hostname = u.hostname;
        const parts = u.pathname.split('/').filter(Boolean);
        builtIn.pageSlug = parts.length ? parts[parts.length - 1] : '';
      }
      if (stream.url && !stream.url.startsWith('data:')) {
        try {
          const parts = new URL(stream.url).pathname.split('/').filter(Boolean);
          builtIn.mediaSlug = parts.length ? parts[parts.length - 1] : '';
        } catch { /* not a URL */ }
      }
    } catch { /* not a URL */ }

    const fillBuiltIns = (s) => {
      let out = s;
      for (const [k, v] of Object.entries(builtIn)) out = out.split(`{${k}}`).join(v);
      return out;
    };
    const queryParam = (url, name) => {
      if (!url || !name) return null;
      try { return new URL(url).searchParams.get(name); } catch { return null; }
    };

    const pageValues = (page && page.values) || {};
    const values = {};
    for (const name of new Set([...Object.keys(builtIn), ...Object.keys(pageValues), ...Object.keys(rule.vars || {})])) {
      if (builtIn[name]) { values[name] = builtIn[name]; continue; }
      const sources = (rule.vars || {})[name] || [];
      const read = pageValues[name] || [];
      let value = '';
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        let v = null;
        if (src.type === 'selector') v = read[i];
        else if (src.type === 'static') v = src.value;
        else if (src.type === 'query') v = queryParam(src.source === 'mediaUrl' ? stream.url : builtIn.pageUrl, src.value);
        if (v != null) {
          const text = fillBuiltIns(String(v)).trim();
          if (text) { value = text; break; }
        }
      }
      values[name] = value;
    }

    let name = rule.template || '{pageTitle}';
    for (const [k, v] of Object.entries(values)) name = name.split(`{${k}}`).join(v || '');
    name = applyTransforms(name, rule.transforms);
    return cut(name, rule.maxLength || 240);
  }

  // bg:4836 Py(): runs IN THE PAGE (scripting.executeScript func). Self-contained.
  function collectValues(vars) {
    const values = {};
    for (const [name, sources] of Object.entries(vars || {})) {
      if (!Array.isArray(sources)) { values[name] = []; continue; }
      values[name] = sources.map((src) => {
        try {
          let v = null;
          if (src.type === 'selector') {
            if (src.value === 'document.title') v = document.title;
            else {
              const el = document.querySelector(src.value);
              if (el) v = src.mode === 'attr' && src.attrName ? el.getAttribute(src.attrName) : (el.innerText || el.textContent);
            }
          }
          if (typeof v === 'string') { v = v.trim(); return v.length ? v : null; }
          return v;
        } catch { return null; }
      });
    }
    return { values };
  }

  const hasSelectors = (vars) => Object.values(vars || {}).some(list => Array.isArray(list) && list.some(s => s && s.type === 'selector'));

  globalThis.SmartNaming = {
    DEFAULT_CONFIG,
    defaultConfig: () => clone(DEFAULT_CONFIG),
    normalizeTransforms,
    applyTransforms,
    normalizeConfig,
    pickRule,
    isDefaultUnchanged,
    applies,
    buildName,
    collectValues,
    hasSelectors
  };
})();
