// Smart naming rules editor: vid-downloader smart-naming/smart-naming-page.js (reformatted), adapted.
// Talks to background.js handleSmartNamingCommand ({ command: "getSmartNamingConfig" | …}).
var ge = 0, ne = /* @__PURE__ */ new WeakMap();
function he(e) {
  var t;
  for (let n of e.currentTarget.querySelectorAll(".combobox-wrapper > .combobox-content:not(.hidden)")) n.parentElement.contains(e.target) || (t = ne.get(n)) == null || t();
}
function ve(e, t, { label: n = document.getElementById(e.dataset.labelId), valueLabel: s = "-", listbox: o, onOpen: r } = {}) {
  let a = `dropdown-${++ge}`, l = document.createElement("button");
  l.type = "button", l.className = "combobox-trigger", l.innerHTML = `
		<span class="combobox-value" id="${a}-value"></span>
		<svg width="14" height="14" viewBox="0 0 14 14" fill="none" class="combobox-icon" aria-hidden="true">
			<path d="M3 5L7 9L11 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
		</svg>`, l.firstElementChild.textContent = s, n && (n.id ||= `${a}-label`, l.setAttribute("aria-labelledby", `${n.id} ${a}-value`), o == null || o.setAttribute("aria-labelledby", n.id)), e.dataset.descriptionId && l.setAttribute("aria-describedby", e.dataset.descriptionId);
  let u = o || t;
  u.id = a, l.setAttribute("aria-controls", a), o && l.setAttribute("aria-haspopup", "listbox"), e.prepend(l);
  let i = (d = false) => {
    t.classList.add("hidden"), t.classList.remove("open-above"), l.setAttribute("aria-expanded", "false"), d && l.focus({ preventScroll: true });
  }, c = () => {
    t.classList.remove("hidden"), l.setAttribute("aria-expanded", "true");
    let d = r == null ? void 0 : r(), p = l.getBoundingClientRect(), v = t.getBoundingClientRect().height;
    t.classList.toggle("open-above", window.innerHeight - p.bottom - 12 < v && p.top - 12 >= v), d == null || d.focus({ preventScroll: true });
  };
  return i(), ne.set(t, i), document.addEventListener("click", he, true), l.addEventListener("click", () => t.classList.contains("hidden") ? c() : i()), e.addEventListener("focusout", (d) => {
    d.relatedTarget && !e.contains(d.relatedTarget) && i();
  }), e.addEventListener("keydown", (d) => {
    d.key !== "Escape" || t.classList.contains("hidden") || (d.preventDefault(), d.stopPropagation(), i(true));
  }), { trigger: l, open: c, close: i };
}
function _(e) {
  return e.querySelector(".combobox-trigger").value;
}
function V(e, t) {
  let n = e == null ? void 0 : e.querySelector(".combobox-trigger");
  if (!n) return;
  let s = [...e.querySelectorAll(".combobox-option")], o = s.find((r) => r.dataset.value === t);
  if (o) {
    n.value = t, n.firstElementChild.textContent = o.textContent;
    for (let r of s) r.setAttribute("aria-selected", String(r === o));
  }
}
function H(e, t, n, { label: s, searchLabels: o } = {}) {
  if (!e) return;
  let r = document.createElement("div");
  r.className = "combobox-content hidden";
  let a = document.createElement("div");
  a.className = "combobox-list", a.setAttribute("role", "listbox");
  let l, u;
  o && (r.innerHTML = `
			<div class="combobox-search-wrapper">
				<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="combobox-search-icon" aria-hidden="true">
					<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
				</svg>
				<input type="text" class="combobox-search">
			</div>`, l = r.querySelector("input"), l.placeholder = o.placeholder, l.setAttribute("aria-label", l.placeholder), u = document.createElement("div"), u.className = "no-results hidden", u.setAttribute("role", "status"), u.textContent = o.noResults), r.append(a), u && r.append(u), e.append(r);
  let i = t.map(({ value: f, label: g, searchText: h }) => {
    let b = document.createElement("button");
    return b.type = "button", b.tabIndex = -1, b.className = "combobox-option", b.dataset.value = f, h && (b.dataset.search = h), b.setAttribute("role", "option"), b.setAttribute("aria-selected", "false"), b.textContent = g, b;
  });
  a.append(...i);
  let c = () => {
    let f = l.value.toLowerCase();
    for (let g of i) {
      let h = (g.dataset.search || g.textContent).toLowerCase().includes(f);
      g.classList.toggle("hidden", !h);
    }
    u.classList.toggle("hidden", i.some((g) => !g.classList.contains("hidden")));
  };
  l == null || l.addEventListener("input", c);
  let { trigger: d, open: p, close: v } = ve(e, r, { label: s, listbox: a, onOpen: () => l ? (l.value = "", c(), l) : i.find((f) => f.getAttribute("aria-selected") === "true") || i[0] });
  e.addEventListener("keydown", (f) => {
    var B, T, te;
    let { key: g, target: h } = f;
    if (h === d && (g === "ArrowUp" || g === "ArrowDown")) {
      f.preventDefault(), p();
      return;
    }
    if (g === "Tab" && r.contains(h)) {
      v(true);
      return;
    }
    let b = a.contains(h);
    if (!b && h !== l || g !== "ArrowDown" && g !== "ArrowUp" && !(b && (g === "Home" || g === "End"))) return;
    f.preventDefault();
    let x = i.filter((pe) => !pe.classList.contains("hidden")), C = x.indexOf(h);
    g === "Home" || C < 0 && g === "ArrowDown" ? (B = x[0]) == null || B.focus() : g === "End" || C < 0 ? (T = x.at(-1)) == null || T.focus() : (te = x[C + (g === "ArrowDown" ? 1 : -1)]) == null || te.focus();
  }), a.addEventListener("click", (f) => {
    let g = f.target.closest(".combobox-option");
    if (!g) return;
    let { value: h } = g.dataset, b = d.value !== h;
    V(e, h), v(true), b && n(h);
  });
}
function se() {
  let e = null, t = 250;
  function n() {
    e && (clearTimeout(e.timeoutId), e.tip.remove(), e = null);
  }
  function s(i) {
    if (!(i != null && i.isConnected) || i.hidden || i.closest(".hidden")) return false;
    let c = window.getComputedStyle(i);
    return c.display !== "none" && c.visibility !== "hidden";
  }
  function o(i) {
    let { left: c, top: d } = i.getBoundingClientRect();
    return { left: c, top: d };
  }
  function r(i) {
    let c = o(i.el);
    return Math.abs(c.left - i.position.left) <= 1 && Math.abs(c.top - i.position.top) <= 1;
  }
  function a(i) {
    i.timeoutId = setTimeout(() => {
      if (e === i) {
        if (!s(i.el) || !r(i)) {
          n();
          return;
        }
        a(i);
      }
    }, t);
  }
  function l(i, c) {
    let d = i.getAttribute("data-tooltip-position") || "auto", p = i.getBoundingClientRect(), v = c.getBoundingClientRect(), f = p.top - 8, g = window.innerHeight - p.bottom - 8, h;
    d === "below" && g >= v.height ? h = p.bottom + 8 : d === "above" && f >= v.height ? h = p.top - v.height - 8 : d === "auto" ? f >= v.height ? h = p.top - v.height - 8 : g >= v.height ? h = p.bottom + 8 : h = p.top - v.height - 8 : d === "below" ? g >= v.height ? h = p.bottom + 8 : f >= v.height ? h = p.top - v.height - 8 : h = p.bottom + 8 : f >= v.height ? h = p.top - v.height - 8 : g >= v.height ? h = p.bottom + 8 : h = p.top - v.height - 8;
    let b = Math.max(8, Math.min(window.innerWidth - v.width - 8, p.left + p.width / 2 - v.width / 2));
    Object.assign(c.style, { position: "fixed", left: `${b}px`, top: `${Math.max(8, h)}px`, transform: "none", pointerEvents: "none" });
  }
  function u(i, { persistent: c = false } = {}) {
    n();
    let d = i.getAttribute("data-tooltip");
    if (!d) return;
    let p = document.createElement("div");
    p.className = "tooltip", p.textContent = d, i.id === "clear-cache-button" && (p.style.whiteSpace = "nowrap"), document.body.appendChild(p), l(i, p), e = { el: i, tip: p, persistent: c, position: o(i), timeoutId: null }, a(e);
  }
  document.addEventListener("pointerover", (i) => {
    let c = i.target.closest("[data-tooltip]");
    c && (e && e.el === c || u(c));
  }, { passive: true }), document.addEventListener("pointerout", (i) => {
    e && (e.persistent || i.relatedTarget && e.el.contains(i.relatedTarget) || n());
  }, { passive: true }), document.addEventListener("click", (i) => {
    let c = i.target.closest('[data-tooltip-clickable="true"]');
    if (c) {
      if ((e == null ? void 0 : e.el) === c && e.persistent) {
        n();
        return;
      }
      u(c, { persistent: true });
      return;
    }
    e != null && e.persistent && n();
  }), document.addEventListener("keydown", (i) => {
    i.key === "Escape" && n();
  }), window.addEventListener("scroll", () => n(), { passive: true }), window.addEventListener("resize", () => n()), window.hideActiveTooltip = n, window.refreshActiveTooltip = (i) => {
    !e || e.el !== i || (e.tip.textContent = i.getAttribute("data-tooltip") || "", i.id === "clear-cache-button" && (e.tip.style.whiteSpace = "nowrap"), l(i, e.tip), e.position = o(i));
  };
}
var ie = window.matchMedia("(prefers-reduced-motion: reduce)"), be = /* @__PURE__ */ new Set(), j = /* @__PURE__ */ new Set(), N = document.documentElement, M = N.dataset.motionPreference || "pending", D = true;
function Z(e) {
  M = ["system", "off", "on"].includes(e) ? e : "system", N.dataset.motionPreference = M;
  let t = M === "off" || M === "system" && ie.matches;
  N.dataset.motion = t ? "off" : "on", t !== D && (D = t, D && (j.forEach((n) => n.cancel()), j.clear()), be.forEach((n) => n(D)));
}
M === "pending" ? N.dataset.motion = "pending" : Z(M);
function Q(e) {
  Z(e);
}
function ye() {
  return D;
}
function Ee() {
  return window.getComputedStyle(N).getPropertyValue("--ease-out").trim() || "ease-out";
}
function O(e, { offsetY: t = 4, duration: n = 200 } = {}) {
  if (!e || ye()) return;
  let s = e.animate([{ opacity: 0, transform: `translateY(${t}px)` }, { opacity: 1, transform: "none" }], { duration: n, easing: Ee() });
  j.add(s), s.onfinish = s.oncancel = () => j.delete(s);
}
ie.addEventListener("change", () => {
  M === "system" && Z("system");
});
document.addEventListener("max-motion-bootstrap", (e) => {
  var t;
  Z(((t = e.detail) == null ? void 0 : t.preference) || N.dataset.motionPreference || "system");
});
function re(e) {
  let t = e.target;
  if (e.defaultPrevented || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !t.matches('input[type="number"]:not(:disabled):not([readonly])') || e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  let n = t.value;
  e.key === "ArrowUp" ? t.stepUp(10) : t.stepDown(10), t.value !== n && t.dispatchEvent(new window.Event("input", { bubbles: true }));
}
var y = null, S = -2, U = "system", X = 3, le = [{ value: "none", label: "No change" }, { value: "capitalize", label: "Capitalize" }, { value: "lowercase", label: "lowercase" }, { value: "uppercase", label: "UPPERCASE" }, { value: "titlecase", label: "Title Case" }], xe = [{ value: "selector-text", label: "Element Text" }, { value: "selector-attr", label: "Element Attribute" }, { value: "query", label: "URL Query Parameter" }, { value: "static", label: "Static Value" }], Le = [{ value: "pageUrl", label: "Page URL" }, { value: "mediaUrl", label: "Media URL" }], oe = { caseMode: "none", substitutions: [] }, ce = window.matchMedia("(prefers-color-scheme: dark)"), $ = document.getElementById("rules-list"), ue = document.getElementById("editor-form"), W = document.getElementById("rule-search"), I = document.getElementById("strategy-list"), Se = document.getElementById("template-chips"), ae = document.getElementById("custom-template-chips"), k = document.getElementById("substitution-list"), G = document.getElementById("url-group"), m = { url: document.getElementById("rule-url"), template: document.getElementById("rule-template"), maxLength: document.getElementById("rule-maxLength"), delay: document.getElementById("rule-delay"), caseMode: document.getElementById("rule-caseMode") }, w = { add: document.getElementById("add-rule-btn"), save: document.getElementById("save-rule-btn"), delete: document.getElementById("delete-rule-btn"), reset: document.getElementById("reset-default-btn"), addStrategy: document.getElementById("add-strategy-btn"), addSubstitution: document.getElementById("add-substitution-btn") };
function we(e = oe) {
  return { caseMode: le.some(({ value: t }) => t === (e == null ? void 0 : e.caseMode)) ? e.caseMode : oe.caseMode, substitutions: (Array.isArray(e == null ? void 0 : e.substitutions) ? e.substitutions : []).slice(0, X).filter((t) => t && typeof t.find == "string" && t.find.length > 0).map((t) => ({ find: t.find, replace: typeof t.replace == "string" ? t.replace : "", regex: !!t.regex, caseSensitive: !!t.caseSensitive })) };
}
function Ae(e) {
  ue.innerHTML = `
		<div class="empty-state">
			<div class="empty-content">
				<h3>Failed to load rules</h3>
				<p>${A(e)}</p>
			</div>
		</div>
	`, w.add.disabled = true, W.disabled = true;
}
function J(e, t) {
  U = e || "system";
  let n = U === "dark" || U === "light" ? U : ce.matches ? "dark" : "light";
  document.documentElement.classList.toggle("theme-light", n === "light");
}
function Ce() {
  chrome.storage.local.get(["settings"], (e) => {
    var t, n, s, o;
    if (chrome.runtime.lastError) {
      console.error("Failed to load smart naming theme setting:", chrome.runtime.lastError);
      return;
    }
    J(((n = (t = e.settings) == null ? void 0 : t.settings) == null ? void 0 : n.theme) || "system", "init"), Q(((o = (s = e.settings) == null ? void 0 : s.settings) == null ? void 0 : o.motionPreference) || "system");
  }), chrome.storage.onChanged.addListener((e, t) => {
    var n, s, o, r;
    t !== "local" || !e.settings || (J(((s = (n = e.settings.newValue) == null ? void 0 : n.settings) == null ? void 0 : s.theme) || "system", "storage"), Q(((r = (o = e.settings.newValue) == null ? void 0 : o.settings) == null ? void 0 : r.motionPreference) || "system"));
  }), ce.addEventListener("change", () => {
    U === "system" && J("system", "system");
  });
}
async function ke() {
  var e;
  Ce();
  try {
    let t = await chrome.runtime.sendMessage({ command: "getSmartNamingConfig" });
    if (!(t != null && t.success)) throw new Error((t == null ? void 0 : t.error) || "Failed to load smart naming config");
    if (!((e = t.config) != null && e.defaultRule) || !Array.isArray(t.config.rules)) throw new Error("Smart naming config payload is invalid");
    y = t.config, De(), se(), z(-1);
  } catch (t) {
    Ae(t.message || "Try reopening this page."), console.error("Error initializing smart naming page:", t);
  }
}
function ee(e = "") {
  if ($.innerHTML = "", !e || "default rule".includes(e)) {
    let t = document.createElement("div");
    t.className = `rule-item ${S === -1 ? "active" : ""}`, t.dataset.ruleIndex = "-1", t.innerHTML = `
			<button type="button" class="rule-select">
				<span class="rule-name">Default Rule</span>
				<span class="rule-url">${A(y.defaultRule.template)}</span>
			</button>
		`, $.appendChild(t);
  }
  y.rules.forEach((t, n) => {
    var u, i;
    let s = ((u = t.urls) == null ? void 0 : u.length) > 0 ? t.urls.join(", ") : t._unsaved ? "New Rule" : "No Domain", o = t.template || "{pageTitle}";
    if (e && !s.toLowerCase().includes(e) && !o.toLowerCase().includes(e)) return;
    let r = t._unsaved, a = document.createElement("div"), l = ["rule-item", n === S ? "active" : ""];
    r && l.push("unsaved"), a.className = l.filter(Boolean).join(" "), a.dataset.ruleIndex = n, a.innerHTML = `
			<button type="button" class="rule-select">
				<span class="rule-name"><span class="rule-index">${n + 1}.</span> ${A(s)}</span>
				<span class="rule-url">${r ? "" : A(o)}</span>
			</button>
			${r ? "" : `
				<label class="toggle-switch">
					<input type="checkbox" role="switch" aria-label="Enable rule ${n + 1}: ${A(s)}" ${t.disabled ? "" : "checked"}>
					<span class="toggle-slider"></span>
				</label>`}
		`, (i = a.querySelector(".toggle-switch input")) == null || i.addEventListener("change", (c) => {
      c.target.checked ? delete t.disabled : t.disabled = true, F();
    }), $.appendChild(a);
  });
}
function z(e) {
  let t = e !== S;
  S = e, ee(W.value.toLowerCase());
  let n;
  e === -1 ? (n = y.defaultRule, G && G.classList.add("hidden"), w.delete.classList.add("hidden"), w.reset.classList.remove("hidden"), document.getElementById("editor-title").textContent = "Edit Default Rule") : (n = y.rules[e], G && G.classList.remove("hidden"), w.delete.classList.remove("hidden"), w.reset.classList.add("hidden"), document.getElementById("editor-title").textContent = "Edit Rule"), E(m.url), E(m.template), E(m.maxLength), E(m.delay), m.url.value = n.urls ? n.urls.join(", ") : "", m.template.value = n.template || "", m.maxLength.value = n.maxLength || 240, m.delay.value = n.delay || 0, qe(n.transforms), Re(n.vars || {}), t && O(ue);
}
function Y() {
  let e = k.querySelectorAll(".substitution-row").length;
  e === 0 ? k.classList.add("hidden") : k.classList.remove("hidden"), w.addSubstitution.disabled = e >= X;
}
function K() {
  I.classList.toggle("hidden", !I.children.length);
  let e = [];
  for (let t of me()) {
    if (t === "__proto__" || !q.isValidAlias(t)) continue;
    let n = document.createElement("button");
    n.type = "button", n.className = "chip", n.dataset.value = `{${t}}`, n.textContent = t, e.push(n);
  }
  ae.replaceChildren(...e), ae.parentElement.classList.toggle("hidden", !e.length);
}
function qe(e) {
  let t = we(e);
  V(m.caseMode, t.caseMode), k.innerHTML = "", t.substitutions.forEach((n) => de(n)), Y();
}
function de(e = { find: "", replace: "", regex: false, caseSensitive: false }, t = false) {
  if (k.querySelectorAll(".substitution-row").length >= X) {
    Y();
    return;
  }
  let n = document.createElement("div");
  n.className = "substitution-row", n.innerHTML = `
		<div class="input-group substitution-field-group">
			<input type="text" class="input-field substitution-find" value="${A(e.find || "")}" placeholder="Find text or regex" aria-label="Find pattern">
		</div>

		<div class="input-group substitution-field-group">
			<input type="text" class="input-field substitution-replace" value="${A(e.replace || "")}" placeholder="Replace with" aria-label="Replacement text">
		</div>

		<div class="input-group substitution-options-group">
			<div class="substitution-options">
				<label class="checkbox-option"><input type="checkbox" class="substitution-regex" ${e.regex ? "checked" : ""}> Regex</label>
				<label class="checkbox-option"><input type="checkbox" class="substitution-case-sensitive" ${e.caseSensitive ? "checked" : ""}> Case sensitive</label>
			</div>
		</div>

		<button class="dismiss-button remove-substitution-btn" title="Remove Substitution">
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
				<line x1="18" y1="6" x2="6" y2="18"></line>
				<line x1="6" y1="6" x2="18" y2="18"></line>
			</svg>
		</button>
	`, n.querySelector(".remove-substitution-btn").addEventListener("click", () => {
    n.remove(), Y(), L();
  }), k.appendChild(n), Y(), t && (O(n), setTimeout(() => {
    var s;
    return (s = n.querySelector(".substitution-find")) == null ? void 0 : s.focus();
  }, 0));
}
function Re(e) {
  I.innerHTML = "";
  for (let [t, n] of Object.entries(e)) Array.isArray(n) && n.forEach((s) => {
    fe(t, s);
  });
  K();
}
function P(e = "") {
  let t = A(e);
  return `<button type="button" class="tooltip-icon cursor-pointer" aria-label="${t}"
		data-tooltip="${t}" data-tooltip-clickable="true">?</button>`;
}
function fe(e = null, t = { type: "selector", value: "", mode: "text" }, n = false) {
  n && !e && (e = Ne(me())), e = e || "variable";
  let s = document.createElement("div");
  s.className = "strategy-row";
  let o = t.type || "selector", r = t.value || "", a = t.mode || "text", l = t.attrName || "", u = t.source || "pageUrl", i = "selector-text";
  o === "selector" ? i = a === "attr" ? "selector-attr" : "selector-text" : o === "static" ? i = "static" : o === "query" && (i = "query"), s.innerHTML = `
		<div class="input-group alias-group">
			<div class="field-heading">
				<span>Alias</span>
				${P("Name used in the template, such as lesson for {lesson}. Use A\u2013Z, a\u2013z, 0\u20139, or _. Start with a letter or _.")}
			</div>
			<input type="text" class="input-field strategy-alias" aria-label="Alias" value="${A(e)}" placeholder="lesson">
		</div>
		
		<div class="input-group type-group">
			<div class="field-heading">
				<span>Value Source</span>
				${P("Choose whether the extension reads a page element, a URL parameter, or text you enter.")}
			</div>
			<div class="combobox-wrapper strategy-type"></div>
		</div>

		<div class="input-group source-group">
			<div class="field-heading">
				<span>URL Source</span>
				${P("Choose the address that contains the parameter, either the page you opened or the media file.")}
			</div>
			<div class="combobox-wrapper strategy-source"></div>
		</div>

		<div class="input-group value-group">
			<div class="field-heading">
				<span class="value-label"></span>
				${P()}
			</div>
			<input type="text" class="input-field strategy-value" value="${A(r)}">
		</div>

		<div class="input-group attr-group">
			<div class="field-heading">
				<span>Attribute Name</span>
				${P("The field to read from the matched element. For an image description, enter alt.")}
			</div>
			<input type="text" class="input-field strategy-attr-name" aria-label="Attribute Name" value="${A(l)}" placeholder="e.g. src, alt, content">
		</div>

		<button class="dismiss-button remove-variable-btn" title="Remove Variable">
			<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
				<line x1="18" y1="6" x2="6" y2="18"></line>
				<line x1="6" y1="6" x2="18" y2="18"></line>
			</svg>
		</button>
	`;
  let c = s.querySelector(".strategy-type"), d = s.querySelector(".strategy-source"), p = s.querySelector(".strategy-value"), v = s.querySelector(".value-label"), f = v.nextElementSibling, g = s.querySelector(".attr-group"), h = s.querySelector(".source-group"), b = (x) => {
    g.classList.toggle("hidden", x !== "selector-attr"), h.classList.toggle("hidden", x !== "query");
    let C = "CSS Selector", B = "e.g. h1.lesson-title", T = "Tells the extension which page element to read. For example, main h1 finds the first heading inside the main section.";
    x === "static" ? (C = "Static Text", B = "e.g. {pageTitle}", T = "Use the same text each time, such as Cooking Class. You can include a default variable like {pageTitle}.") : x === "query" && (C = "Parameter Name", B = "e.g. episode", T = "Enter just the name. For ?episode=07, enter episode to use 07 in the filename."), v.textContent = C, p.setAttribute("aria-label", C), p.placeholder = B, f.dataset.tooltip = T, f.setAttribute("aria-label", T);
  };
  if (H(c, xe, (x) => {
    s.querySelectorAll("input").forEach((C) => E(C)), b(x), L();
  }, { label: c.previousElementSibling.firstElementChild }), V(c, i), b(i), H(d, Le, L, { label: d.previousElementSibling.firstElementChild }), V(d, u === "mediaUrl" ? "mediaUrl" : "pageUrl"), s.querySelector(".remove-variable-btn").addEventListener("click", () => {
    s.remove(), K(), L();
  }), I.appendChild(s), n) {
    O(s);
    let x = s.querySelector(".strategy-value");
    setTimeout(() => x == null ? void 0 : x.focus(), 0);
  }
}
var q = { getInvalidCharError: (e) => {
  if (!e || typeof e != "string") return null;
  let t = [], n = e.match(/[\s"<>\\^`{|}]/g) || [];
  t.push(...n);
  for (let r = 0; r < e.length; r++) {
    let a = e.charCodeAt(r);
    (a < 32 || a === 127) && !t.includes(e[r]) && t.push(e[r]);
  }
  return t.length === 0 ? null : `Invalid characters in URL pattern: ${[...new Set(t)].sort().map((r) => {
    if (r === " ") return "space";
    if (r === "	") return "tab";
    if (r === `
`) return "newline";
    let a = r.charCodeAt(0);
    return a < 32 || a === 127 ? `control(${a})` : `'${r}'`;
  }).join(", ")}`;
}, checkDuplicateUrl: (e, t = -1) => {
  for (let n = 0; n < y.rules.length; n++) {
    if (n === t) continue;
    let s = y.rules[n];
    if (s.urls && s.urls.includes(e)) return true;
  }
  return false;
}, isValidTemplate: (e) => !e || typeof e != "string" ? false : /^[^{}]*(\{[a-zA-Z_][a-zA-Z0-9_]*\}[^{}]*)*$/.test(e), isValidAlias: (e) => !e || typeof e != "string" ? false : /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(e), isValidSelector: (e) => {
  if (!e || typeof e != "string") return false;
  try {
    return document.querySelector(e), true;
  } catch {
    return false;
  }
}, isValidAttrName: (e) => !e || typeof e != "string" ? false : /^[a-zA-Z][a-zA-Z0-9-]*$/.test(e), isValidMaxLength: (e) => {
  let t = parseInt(e, 10);
  return !isNaN(t) && t >= 1 && t <= 240;
}, isValidRegexPattern: (e) => {
  try {
    return new RegExp(e, "g"), true;
  } catch {
    return false;
  }
} };
function Ie(e) {
  let t = /* @__PURE__ */ new Map(), n = e.querySelector(".strategy-alias"), s = e.querySelector(".strategy-value"), o = e.querySelector(".strategy-attr-name"), r = n.value.trim(), a = _(e.querySelector(".strategy-type")), l = s.value.trim(), u = o.value.trim();
  return r ? r === "__proto__" ? t.set(n, "Choose a different alias. __proto__ is reserved.") : q.isValidAlias(r) || t.set(n, "Use letters, digits, or underscores. Start with a letter or underscore.") : t.set(n, "Alias is required"), l ? a === "selector-text" || a === "selector-attr" ? q.isValidSelector(l) || t.set(s, "Invalid CSS selector") : a === "query" && (/^[a-zA-Z0-9_\-.[\]]+$/.test(l) || t.set(s, "Invalid parameter name")) : t.set(s, "Value is required"), a === "selector-attr" && (u ? q.isValidAttrName(u) || t.set(o, "Invalid attribute name") : t.set(o, "Attribute name required")), { valid: t.size === 0, fieldErrors: t };
}
function Te(e) {
  let t = /* @__PURE__ */ new Map(), n = e.querySelector(".substitution-find"), s = e.querySelector(".substitution-regex"), o = n.value;
  return o ? s.checked && !q.isValidRegexPattern(o) && t.set(n, "Invalid regex pattern") : t.set(n, "Find value is required"), { valid: t.size === 0, fieldErrors: t };
}
function R(e, t) {
  if (!e) return;
  let n = e.closest(".input-group") || e.parentElement;
  if (t) {
    let s = n == null ? void 0 : n.querySelector(".error-msg");
    s || (s = document.createElement("span"), s.className = "error-msg", (e.closest(".strategy-row") || e.closest(".substitution-row")) && s.classList.add("compact"), n == null || n.appendChild(s)), s.textContent = t, e.classList.add("error");
  } else {
    let s = n == null ? void 0 : n.querySelector(".error-msg");
    s && s.remove(), e.classList.remove("error");
  }
}
function E(e) {
  R(e, "");
}
function Me() {
  let e = false, t = m.template.value.trim();
  if (t ? q.isValidTemplate(t) ? E(m.template) : (R(m.template, "Use an alias in braces, for example {lesson_2}."), e = true) : (R(m.template, "Template cannot be empty"), e = true), q.isValidMaxLength(m.maxLength.value) ? E(m.maxLength) : (R(m.maxLength, "1-240"), e = true), S !== -1) {
    let o = m.url.value.split(",").map((r) => r.trim()).filter(Boolean);
    if (o.length === 0) R(m.url, "At least one URL pattern required"), e = true;
    else {
      let r = null;
      for (let a of o) {
        let l = q.getInvalidCharError(a);
        if (l) {
          r = `Invalid character in '${a}': ${l}`;
          break;
        }
        if (q.checkDuplicateUrl(a, S)) {
          r = `Rule for '${a}' already exists`;
          break;
        }
      }
      r ? (R(m.url, r), e = true) : E(m.url);
    }
  }
  return Array.from(I.querySelectorAll(".strategy-row")).forEach((o) => {
    let r = Ie(o);
    o.querySelectorAll("input").forEach((a) => E(a)), r.valid || (r.fieldErrors.forEach((a, l) => {
      R(l, a);
    }), e = true);
  }), Array.from(k.querySelectorAll(".substitution-row")).forEach((o) => {
    let r = Te(o);
    o.querySelectorAll("input").forEach((a) => E(a)), r.valid || (r.fieldErrors.forEach((a, l) => {
      R(l, a);
    }), e = true);
  }), { valid: !e };
}
function $e() {
  if (!Me().valid) return;
  let t = m.template.value.trim(), n = parseInt(m.maxLength.value, 10), s = parseInt(m.delay.value, 10) || 0, o = { caseMode: _(m.caseMode), substitutions: Array.from(k.querySelectorAll(".substitution-row")).map((u) => ({ find: u.querySelector(".substitution-find").value, replace: u.querySelector(".substitution-replace").value, regex: u.querySelector(".substitution-regex").checked, caseSensitive: u.querySelector(".substitution-case-sensitive").checked })).filter((u) => u.find).slice(0, X) }, r = /* @__PURE__ */ Object.create(null);
  Array.from(I.querySelectorAll(".strategy-row")).forEach((u) => {
    let i = u.querySelector(".strategy-alias").value.trim(), c = _(u.querySelector(".strategy-type")), d = u.querySelector(".strategy-value").value.trim(), p = u.querySelector(".strategy-attr-name").value.trim(), v = _(u.querySelector(".strategy-source"));
    r[i] || (r[i] = []);
    let f = {};
    c === "selector-text" ? (f.type = "selector", f.value = d, f.mode = "text") : c === "selector-attr" ? (f.type = "selector", f.value = d, f.mode = "attr", f.attrName = p) : c === "static" ? (f.type = "static", f.value = d) : c === "query" && (f.type = "query", f.value = d, f.source = v), r[i].push(f);
  });
  let l = { template: t, maxLength: n, delay: s, vars: r, transforms: o };
  S === -1 ? y.defaultRule = l : y.rules[S] = { ...l, ...y.rules[S].disabled ? { disabled: true } : {}, urls: m.url.value.split(",").map((u) => u.trim()).filter(Boolean) }, F(), ee(W.value.toLowerCase()), Be(w.save);
}
function Be(e) {
  e.classList.add("success"), setTimeout(() => {
    e.classList.remove("success");
  }, 1e3);
}
function me() {
  return new Set(Array.from(I.querySelectorAll(".strategy-alias"), (e) => e.value.trim()));
}
function Ne(e) {
  let t = "variable";
  for (let n = 1; e.has(t); n++) t = `variable${n}`;
  return t;
}
function Ue() {
  let e = y.rules.findIndex((s) => s._unsaved), t = e !== -1;
  if (e === -1) {
    let s = { urls: [], template: "", maxLength: y.defaultRule.maxLength || 240, delay: y.defaultRule.delay || 0, vars: {}, _unsaved: true };
    y.rules.push(s), F(), e = y.rules.length - 1;
  }
  z(e);
  let n = $.querySelector(".rule-item.unsaved");
  n && (t && (n.classList.add("shake"), setTimeout(() => n.classList.remove("shake"), 500)), n.scrollIntoView({ behavior: "smooth", block: "nearest" }));
}
function _e() {
  S !== -1 && window.confirm("Are you sure you want to delete this rule?") && (y.rules.splice(S, 1), F(), z(-1));
}
async function Ve() {
  if (confirm("Reset Default Rule to original settings?")) try {
    let e = await chrome.runtime.sendMessage({ command: "getDefaultSmartNamingConfig" });
    e && e.success && (y.defaultRule = e.config.defaultRule, F(), z(-1));
  } catch (e) {
    console.error("Failed to reset default rule:", e);
  }
}
function F() {
  chrome.runtime.sendMessage({ command: "updateSmartNamingConfig", config: y }).catch((e) => console.error("Failed to save config:", e));
}
function L() {
  if (S >= 0 && !y.rules[S]._unsaved) {
    let t = $.querySelector(".rule-item.active");
    t && t.classList.add("edited");
  }
}
function De() {
  document.addEventListener("keydown", re), $.addEventListener("click", (e) => {
    var s;
    let t = e.target.closest(".rule-select");
    if (!t) return;
    let n = Number(t.closest(".rule-item").dataset.ruleIndex);
    n !== S && (z(n), (s = $.querySelector(".rule-item.active .rule-select")) == null || s.focus({ preventScroll: true }));
  }), w.add.addEventListener("click", Ue), w.save.addEventListener("click", $e), w.delete.addEventListener("click", _e), w.reset.addEventListener("click", Ve), w.addStrategy.addEventListener("click", () => {
    fe(null, { type: "selector", value: "", mode: "text" }, true), K(), L();
  }), w.addSubstitution.addEventListener("click", () => {
    de({ find: "", replace: "", regex: false, caseSensitive: false }, true), L();
  }), W.addEventListener("input", (e) => {
    ee(e.target.value.toLowerCase());
  }), m.url.addEventListener("input", () => {
    E(m.url), L();
  }), m.template.addEventListener("input", () => {
    E(m.template), L();
  }), m.maxLength.addEventListener("input", () => {
    E(m.maxLength), L();
  }), H(m.caseMode, le, L), I.addEventListener("input", (e) => {
    e.target.matches("input") && (E(e.target), e.target.matches(".strategy-alias") && K(), L());
  }), k.addEventListener("input", (e) => {
    e.target.matches("input") && (e.target.type !== "checkbox" && E(e.target), L());
  }), k.addEventListener("change", (e) => {
    if (!e.target.matches("input")) return;
    let t = e.target.closest(".substitution-row"), n = t == null ? void 0 : t.querySelector(".substitution-find");
    n && E(n), L();
  }), Se.addEventListener("click", (e) => {
    let t = e.target.closest(".chip");
    if (!t) return;
    let n = m.template, s = t.dataset.value, o = n.selectionStart;
    n.value = n.value.slice(0, o) + s + n.value.slice(n.selectionEnd), n.selectionStart = n.selectionEnd = o + s.length, n.focus(), E(n), L();
  });
}
function A(e) {
  return typeof e != "string" ? "" : e.replace(/[&<>"']/g, (t) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[t]);
}
document.getElementById("naming-help-btn").addEventListener("click", () => {
  var e;
  (e = window.hideActiveTooltip) == null || e.call(window), document.getElementById("naming-guide").showModal();
});
ke();
