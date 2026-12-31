//! Browser-side injected scripts:
//! 1. `DETERMINISM_INIT_JS`:
//!    - Running clock starting from a fixed UTC instant (`FIXED_EPOCH + performance.now()`) via
//!      `Proxy(Date)` so `Date()` without `new` returns a string and `lodash.debounce`/timers work.
//!    - Deterministic PRNG (`Math.random`, `crypto.getRandomValues`, `crypto.randomUUID`).
//!    - 1ms CSS animation/transition durations so `transitionend` / `animationend` still fire.
//!    - Activity counters (`mutations`, `fetches`, `opens`, `prints`, `clipboard`, `downloads`)
//!      for suspected dead-click detection (Item 2).
//!    - Normal-mode JSON API response shape observer (`takeObservedShapes()`) for Item 9.
//!    - Dev-tool overlay hiding (`setDevToolsHidden(bool)`) for Next/Vite/Nuxt/Astro (Item 7).
//!    - Storage digest (`storageDigest()`), visible text digest (`visibleTextDigest()`), and
//!      framework element source lookup (`sourceOf()` / `sourceFromElement()`).
//! 2. `INSPECT_STATE_JS`:
//!    - Deep structural layout fingerprint: single-child wrappers do not count toward depth,
//!      up to 6000 nodes & 24 effective depth, repeated rows compared as a set of distinct
//!      patterns (Item 3).
//!    - Round-robin grouped actions so long product lists never starve footer/nav buttons (Item 4).
//!    - Explicit reporting of truncated actions and below-4000px elements for `skipped` (Item 6).
//!    - Accurate Next.js 15 error detection (never treats bare `<nextjs-portal>` badge as error, Item 7).
//! 3. `prepare_action_target_js`:
//!    - Scrolls target into view, computes visible-intersection center `(x, y)` for real CDP mouse
//!      clicks & `Input.insertText` (Item 1), and checks element occlusion for definite `dead-click` (Item 2).

/// Injected via `Page.addScriptToEvaluateOnNewDocument` before any page code runs.
pub const DETERMINISM_INIT_JS: &str = r##"(() => {
  if (globalThis.__frontEngineInstalled) return;
  globalThis.__frontEngineInstalled = true;

  // --- Running deterministic clock (fixed start + elapsed performance.now()) via Proxy ---
  const FIXED_EPOCH = Date.UTC(2026, 9, 14, 8, 30, 0);
  const RealDate = Date;
  const realPerfNow = performance.now.bind(performance);
  const currentMs = () => FIXED_EPOCH + Math.floor(realPerfNow());

  const DateProxy = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      if (args.length === 0) {
        return Reflect.construct(target, [currentMs()], newTarget);
      }
      return Reflect.construct(target, args, newTarget);
    },
    apply(_target, _thisArg, _args) {
      return new RealDate(currentMs()).toString();
    },
    get(target, prop, receiver) {
      if (prop === "now") return currentMs;
      return Reflect.get(target, prop, receiver);
    },
  });
  try { globalThis.Date = DateProxy; } catch {}

  // --- Deterministic PRNG (mulberry32) ---
  let seed = 0x2f6e2b1;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Math.random = nextRand;
  try {
    if (globalThis.Crypto && Crypto.prototype) {
      Crypto.prototype.getRandomValues = function (array) {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(nextRand() * 256);
        return array;
      };
      Crypto.prototype.randomUUID = function () {
        const hex = Array.from(this.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
      };
    }
  } catch {}

  // --- Activity counters for dead-click side-effect verification (Item 2) ---
  let mutations = 0;
  let totalFetches = 0;
  let openCalls = 0;
  let printCalls = 0;
  let clipboardCalls = 0;
  let downloadCalls = 0;

  // --- Safe dialog & popup stubs so clicking "Delete" or "Pay" never hangs or opens windows ---
  window.alert = () => {};
  window.confirm = () => true;
  window.prompt = () => "";
  window.open = () => { openCalls++; return null; };
  try { window.print = () => { printCalls++; }; } catch {}

  // Track clipboard writes without breaking functionality.
  try {
    if (navigator.clipboard) {
      const origWriteText = navigator.clipboard.writeText?.bind(navigator.clipboard);
      if (origWriteText) {
        navigator.clipboard.writeText = (...args) => {
          clipboardCalls++;
          return Promise.resolve(origWriteText(...args)).catch(() => {});
        };
      }
      const origWrite = navigator.clipboard.write?.bind(navigator.clipboard);
      if (origWrite) {
        navigator.clipboard.write = (...args) => {
          clipboardCalls++;
          return Promise.resolve(origWrite(...args)).catch(() => {});
        };
      }
    }
  } catch {}

  // Track <a download> clicks.
  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[download]") : null;
    if (a) downloadCalls++;
  }, true);

  // --- Near-instant CSS transitions/animations (1ms, NOT 0s!) so transitionend/animationend still fire ---
  const injectStillStyle = () => {
    if (document.getElementById("__front_engine_still_css")) return;
    const style = document.createElement("style");
    style.id = "__front_engine_still_css";
    style.textContent = `
      *, *::before, *::after {
        animation-duration: 1ms !important;
        animation-delay: 0ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 1ms !important;
        transition-delay: 0ms !important;
        scroll-behavior: auto !important;
        caret-color: transparent !important;
      }
    `;
    (document.head || document.documentElement)?.appendChild(style);
  };
  if (document.documentElement) injectStillStyle();
  document.addEventListener("DOMContentLoaded", injectStillStyle, { once: true });

  // --- Hide framework dev-tool badges/overlays during screenshots & probe (Item 7) ---
  const setDevToolsHidden = (hidden) => {
    const id = "__front_engine_hide_devtools";
    const existing = document.getElementById(id);
    if (!hidden) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const style = document.createElement("style");
    style.id = id;
    style.textContent = `
      nextjs-portal,
      next-route-announcer,
      astro-dev-toolbar,
      #__nuxt-devtools-container,
      #nuxt-devtools-container,
      #__vue-devtools-container__,
      vite-plugin-checker-error-overlay {
        display: none !important;
        visibility: hidden !important;
        opacity: 0 !important;
        pointer-events: none !important;
      }
    `;
    (document.head || document.documentElement)?.appendChild(style);
  };

  // --- Error collector ---
  const errors = [];
  window.addEventListener("error", (e) => {
    const msg = String(e.message || e.error || "JS error");
    if (/ResizeObserver loop/i.test(msg)) return;
    errors.push({
      message: msg,
      source: e.filename || null,
      line: e.lineno || null,
    });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason ? String(e.reason.message || e.reason) : "unhandled rejection";
    errors.push({ message: reason, source: null, line: null });
  });

  // --- Track in-flight fetch() calls & observe real JSON shapes in normal mode (Item 9) ---
  let inFlightFetches = 0;
  const observedShapes = {};
  if (typeof window.fetch === "function") {
    const realFetch = window.fetch.bind(window);
    window.fetch = (...args) => {
      inFlightFetches++;
      totalFetches++;
      const req = args[0];
      const init = args[1] || {};
      const method = String((init && init.method) || (req && req.method) || "GET").toUpperCase();
      const rawUrl = typeof req === "string" ? req : (req && req.url ? req.url : "");
      return realFetch(...args).then((res) => {
        try {
          const ct = (res.headers && res.headers.get("content-type")) || "";
          if (res.ok && ct.includes("json") && rawUrl) {
            const u = new URL(rawUrl, location.href);
            if (u.origin === location.origin) {
              const key = `${method} ${u.pathname}`;
              res.clone().json().then((parsed) => {
                if (parsed !== undefined) observedShapes[key] = parsed;
              }).catch(() => {});
            }
          }
        } catch {}
        return res;
      }).finally(() => {
        inFlightFetches = Math.max(0, inFlightFetches - 1);
      });
    };
  }

  // --- Mutation quiescence helper ---
  let observer = null;
  const ensureObserver = () => {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(() => { mutations++; });
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  ensureObserver();
  document.addEventListener("DOMContentLoaded", ensureObserver, { once: true });

  const waitFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const settle = async (maxMs = 600) => {
    injectStillStyle();
    ensureObserver();
    const start = realPerfNow();
    while (realPerfNow() - start < Math.min(maxMs, 450)) {
      const imgsBusy = Array.from(document.images).some((img) => !img.complete && img.offsetWidth > 0);
      const fontsBusy = document.fonts && document.fonts.status === "loading";
      if (inFlightFetches === 0 && !imgsBusy && !fontsBusy) break;
      await sleep(12);
    }
    let stableRounds = 0;
    while (realPerfNow() - start < maxMs && stableRounds < 2) {
      const before = mutations;
      await waitFrame();
      await sleep(14);
      if (inFlightFetches === 0 && mutations === before) stableRounds++;
      else stableRounds = 0;
    }
    await waitFrame();
    return { settledMs: Math.round(realPerfNow() - start) };
  };

  // --- Storage digest so cheap-return only happens when storage/cookies didn't mutate ---
  const storageDigest = () => {
    try {
      const dump = (st) => {
        const keys = [];
        for (let i = 0; i < st.length; i++) keys.push(st.key(i));
        keys.sort();
        return keys.map((k) => `${k}=${st.getItem(k)}`).join("\u0000");
      };
      return `L:${dump(localStorage)}\u0001S:${dump(sessionStorage)}\u0001C:${document.cookie || ""}`;
    } catch {
      return "";
    }
  };

  const visibleTextDigest = () => {
    try {
      return (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 4000);
    } catch {
      return "";
    }
  };

  // Computed visual style digest (colors, backgrounds, borders, shadows) ignoring raw `html`
  // attributes like `data-theme`/`class`, so theme confirmation only succeeds when pixels actually change!
  const themeVisualDigest = () => {
    try {
      const els = [document.documentElement, document.body];
      if (document.body) {
        for (const el of document.body.querySelectorAll("h1,h2,h3,p,a,button,main,nav,header,footer,section,article,div,input")) {
          if (els.length >= 48) break;
          const r = el.getBoundingClientRect();
          if (r.width > 1 && r.height > 1) els.push(el);
        }
      }
      return els.filter(Boolean).map((el) => {
        const s = getComputedStyle(el);
        return `${el.tagName}:${s.color}|${s.backgroundColor}|${s.borderTopColor}|${s.boxShadow}|${s.backgroundImage}`;
      }).join("\n");
    } catch {
      return "";
    }
  };

  const activitySnapshot = () => {
    const ae = document.activeElement;
    const activeSig = ae ? `${ae.tagName}#${ae.id || ""}` : "";
    return {
      mutations,
      fetches: totalFetches,
      opens: openCalls,
      prints: printCalls,
      clipboard: clipboardCalls,
      downloads: downloadCalls,
      url: location.href,
      activeSig,
      storage: storageDigest(),
    };
  };

  // --- Extract genuine component source file & line from React / Vue / Svelte dev metadata ---
  const sourceFromElement = (el) => {
    let cur = el;
    let steps = 0;
    while (cur && cur.nodeType === 1 && steps < 8) {
      steps++;
      if (cur.__svelte_meta && cur.__svelte_meta.loc && cur.__svelte_meta.loc.file) {
        return {
          file: String(cur.__svelte_meta.loc.file),
          line: Number(cur.__svelte_meta.loc.line) || null,
        };
      }
      let vcomp = cur.__vueParentComponent;
      let vDepth = 0;
      while (vcomp && vDepth < 8) {
        vDepth++;
        const vf = vcomp.type && vcomp.type.__file;
        if (vf) return { file: String(vf), line: null };
        vcomp = vcomp.parent;
      }
      const fiberKey = Object.keys(cur).find(
        (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")
      );
      if (fiberKey) {
        let fiber = cur[fiberKey];
        let fDepth = 0;
        while (fiber && fDepth < 12) {
          fDepth++;
          if (fiber._debugSource && fiber._debugSource.fileName) {
            return {
              file: String(fiber._debugSource.fileName),
              line: Number(fiber._debugSource.lineNumber) || null,
            };
          }
          const stack =
            typeof fiber._debugStack === "string"
              ? fiber._debugStack
              : fiber._debugStack && typeof fiber._debugStack.stack === "string"
                ? fiber._debugStack.stack
                : null;
          if (stack) {
            const m = stack.match(/(?:https?:\/\/[^/\s)]+\/|file:\/\/)([^\s:?)]+\.(?:tsx|jsx|ts|js|vue|svelte))(?:\?[^:)]*)?:(\d+)/);
            if (m && !m[1].includes("node_modules")) {
              return { file: m[1], line: Number(m[2]) || null };
            }
          }
          fiber = fiber.return;
        }
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const sourceOf = (selector) => {
    if (!selector) return null;
    try {
      const el = document.querySelector(selector);
      if (!el) return null;
      return sourceFromElement(el);
    } catch {
      return null;
    }
  };

  // --- Long-text stress helper (for static/client-only apps in `long` data mode) ---
  const applyLongTextStress = () => {
    if (document.documentElement.dataset.frontLongApplied === "1") return;
    document.documentElement.dataset.frontLongApplied = "1";
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let count = 0;
    let node;
    while ((node = walker.nextNode()) && count < 40) {
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") continue;
      const text = (node.nodeValue || "").trim();
      if (text.length >= 4 && text.length <= 60) {
        node.nodeValue = `${text} — VeryLongSyntheticOverflowCheckTokenWithoutSpacesToStressLayoutWrapping`;
        count++;
      }
    }
  };

  globalThis.__frontEngine = {
    settle,
    errors,
    takeErrors: () => errors.splice(0, errors.length),
    takeObservedShapes: () => {
      const copy = { ...observedShapes };
      for (const k of Object.keys(observedShapes)) delete observedShapes[k];
      return copy;
    },
    storageDigest,
    visibleTextDigest,
    themeVisualDigest,
    activitySnapshot,
    setDevToolsHidden,
    sourceOf,
    sourceFromElement,
    applyLongTextStress,
  };
})();"##;

/// Detect Vite or Next.js compile-error overlay in the current document.
pub const DETECT_COMPILE_ERROR_JS: &str = r##"(() => {
  const viteOverlay = document.querySelector("vite-error-overlay");
  if (viteOverlay) {
    const text = (viteOverlay.shadowRoot ? viteOverlay.shadowRoot.textContent : viteOverlay.textContent) || "Vite compile error";
    return text.trim().slice(0, 1200);
  }
  const nextPortal = document.querySelector("nextjs-portal");
  if (nextPortal && nextPortal.shadowRoot) {
    const txt = (nextPortal.shadowRoot.textContent || "").trim();
    if (/Failed to compile|Build Error|Module not found|SyntaxError|Parsing ecmascript source code/i.test(txt)) {
      return txt.slice(0, 1200);
    }
  }
  const bodyTxt = (document.body?.innerText || "").slice(0, 1200);
  if (/^\s*(Failed to compile|Build Error|\[plugin:vite:|Internal server error:)/im.test(bodyTxt)) {
    return bodyTxt.trim();
  }
  return null;
})()"##;

/// Evaluates inside the current page to produce:
/// - `skeleton`: full-page structural fingerprint (single-child wrappers do NOT count toward depth;
///   repeated rows compared as a set of distinct patterns so badge/non-badge rows don't explode states)
/// - `routeKey`, `url`, `screen`, `loginDetected`, `serverError`, `compileError`, `viteCss`
/// - `actions`: grouped round-robin interactive actions (first 1 per repeated group, then 2nd, etc.)
/// - `truncatedActions` & `belowFoldActions`: explicit skipped items so nothing vanishes silently
pub const INSPECT_STATE_JS: &str = r##"(() => {
  const MAX_NODES = 6000;
  const MAX_EFFECTIVE_DEPTH = 24;
  const MAX_ACTIONS = 60;
  let visited = 0;

  const IGNORED_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "META", "LINK", "HEAD",
    "NEXTJS-PORTAL", "NEXT-ROUTE-ANNOUNCER", "VITE-ERROR-OVERLAY",
    "ASTRO-DEV-TOOLBAR", "VITE-PLUGIN-CHECKER-ERROR-OVERLAY"
  ]);
  const IGNORED_IDS = new Set([
    "__nuxt-devtools-container",
    "nuxt-devtools-container",
    "__vue-devtools-container__"
  ]);
  const WRAPPER_TAGS = new Set(["div", "span", "section", "article", "main", "aside", "header", "footer"]);

  const normalizeRoute = () => {
    const u = new URL(location.href);
    const normSegs = (p) => p
      .split("/")
      .map((seg) => {
        if (!seg) return "";
        if (/^\d+$/.test(seg)) return ":id";
        if (/^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(seg)) return ":uuid";
        if (/^[0-9a-f]{16,}$/i.test(seg)) return ":hex";
        return seg;
      })
      .join("/");
    const hash = u.hash && u.hash.startsWith("#/") ? "#" + normSegs(u.hash.slice(1).split("?")[0]) : "";
    return normSegs(u.pathname) + hash;
  };

  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (IGNORED_TAGS.has(el.tagName) || IGNORED_IDS.has(el.id)) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") <= 0.01) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };

  const structuralSig = (el, effDepth) => {
    if (visited >= MAX_NODES || effDepth > MAX_EFFECTIVE_DEPTH) return "";
    visited++;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || "";
    const type = tag === "input" ? (el.getAttribute("type") || "text") : "";
    const stateFlags = [];
    for (const attr of ["aria-expanded", "aria-selected", "aria-checked", "aria-current", "aria-modal", "open", "data-state"]) {
      const v = el.getAttribute(attr);
      if (v !== null && v !== "" && v !== "false") stateFlags.push(`${attr}=${v}`);
    }
    if (el.disabled) stateFlags.push("disabled");

    const closedDetails = tag === "details" && !el.open;
    const visChildren = [];
    for (const ch of el.children) {
      if (closedDetails && ch.tagName !== "SUMMARY") continue;
      if (!isVisible(ch)) continue;
      visChildren.push(ch);
    }

    // Item 3: Plain single-child wrapper containers do NOT count toward effective depth!
    const isPlainSingleWrapper =
      visChildren.length === 1 &&
      WRAPPER_TAGS.has(tag) &&
      !role &&
      stateFlags.length === 0;
    const nextDepth = isPlainSingleWrapper ? effDepth : effDepth + 1;

    // Only emit coarse box coordinates on overlay/landmark panels (never on body, lists, or rows,
    // so identical rows at different Y positions or lists with 3 vs 4 items share the exact same fingerprint!).
    let box = "";
    if (!isPlainSingleWrapper && (role === "dialog" || tag === "dialog" || tag === "nav" || tag === "aside")) {
      const r = el.getBoundingClientRect();
      box = `@${Math.round(r.left / 128)},${Math.round(r.top / 128)},${Math.round(r.width / 128)},${Math.round(r.height / 128)}`;
    }

    const childSigs = [];
    for (const ch of visChildren) {
      const s = structuralSig(ch, nextDepth);
      if (s) childSigs.push(s);
    }

    // Item 3: Repeated rows compared as a pure SET of distinct patterns (without per-pattern count),
    // so e.g. [row, row+badge, row, row+badge] and [row, row, row+badge] produce the exact same fingerprint!
    let inner = "";
    if (childSigs.length > 0) {
      const counts = new Map();
      for (const s of childSigs) counts.set(s, (counts.get(s) || 0) + 1);
      const hasRepetition = Array.from(counts.values()).some((c) => c >= 2);
      if (hasRepetition && childSigs.length >= 3) {
        const distinct = Array.from(counts.keys()).sort();
        inner = `set(${distinct.join("|")})`;
      } else {
        inner = childSigs.join(",");
      }
    }

    if (isPlainSingleWrapper && inner) return inner;
    const head = `${tag}${role ? `[r=${role}]` : ""}${type ? `[t=${type}]` : ""}${stateFlags.length ? `[${stateFlags.join(";")}]` : ""}${box}`;
    return inner ? `${head}(${inner})` : head;
  };

  const body = document.body;
  const skeleton = body ? structuralSig(body, 0) : "empty";

  const firstH1 = document.querySelector("h1, [role='heading']");
  const h1Text = firstH1 ? (firstH1.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60) : "";
  const titleText = (document.title || "").trim().slice(0, 60);
  const routeKey = normalizeRoute();
  const screen = h1Text || titleText || routeKey || "/";

  const hasPasswordInput = Array.from(document.querySelectorAll("input[type='password']")).some(isVisible);
  const routeLooksLogin = /\/(login|signin|sign-in|auth|logowanie)\b/i.test(routeKey);
  const loginDetected = hasPasswordInput || routeLooksLogin;

  // Item 7: Never treat bare `<nextjs-portal>` dev badge as a server error!
  // Only recognize real error messages or Next.js runtime/compile error text.
  const bodyTextSample = (body?.innerText || "").slice(0, 1200);
  let nextPortalRuntimeError = false;
  let compileError = null;

  const viteOverlay = document.querySelector("vite-error-overlay");
  if (viteOverlay) {
    const txt = (viteOverlay.shadowRoot ? viteOverlay.shadowRoot.textContent : viteOverlay.textContent) || "Vite compile error";
    compileError = txt.trim().slice(0, 1200);
  } else {
    const nextPortal = document.querySelector("nextjs-portal");
    if (nextPortal && nextPortal.shadowRoot) {
      const txt = (nextPortal.shadowRoot.textContent || "").trim();
      if (/Failed to compile|Build Error|Module not found|SyntaxError|Parsing ecmascript source code/i.test(txt)) {
        compileError = txt.slice(0, 1200);
      } else if (/Unhandled Runtime Error|Server Error|Runtime TypeError|Runtime ReferenceError/i.test(txt)) {
        nextPortalRuntimeError = true;
      }
    }
  }
  if (!compileError && /^\s*(Failed to compile|Build Error|\[plugin:vite:|Internal server error:)/im.test(bodyTextSample)) {
    compileError = bodyTextSample.trim();
  }

  const serverError =
    nextPortalRuntimeError ||
    /\b(500\s*Internal Server Error|Application error: a server-side exception|__next_error__|Unhandled Runtime Error)\b/i.test(bodyTextSample) ||
    Boolean(document.querySelector(".next-error-h1"));

  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/([^\w-])/g, "\\$1"));
  const selectorFor = (el) => {
    if (el.id) return `#${cssEscape(el.id)}`;
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-front-id");
    if (testId) return `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${cssEscape(cur.id)}`);
        break;
      }
      const role = cur.getAttribute("role");
      if (role) part += `[role="${role}"]`;
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sameTag.length > 1) {
          part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(" > ");
  };

  const labelFor = (el) => {
    const aria = el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder");
    if (aria && aria.trim()) return aria.trim().replace(/\s+/g, " ").slice(0, 60);
    const txt = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
    if (txt) return txt.slice(0, 60);
    const val = el.getAttribute("value") || el.getAttribute("href") || el.tagName.toLowerCase();
    return String(val).slice(0, 60);
  };

  // Structural group key WITHOUT text or href (Item 4): repeated product cards/list rows share one groupKey!
  const groupKeyFor = (el) => {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
      const tag = cur.tagName.toLowerCase();
      const role = cur.getAttribute("role") || "";
      // Include stable container id only for landmarks/nav/footer/header, not per-item ids like `product-12`.
      const id = cur.id && !/\d/.test(cur.id) && (tag === "nav" || tag === "footer" || tag === "header" || tag === "aside" || tag === "main")
        ? `#${cur.id}`
        : "";
      parts.unshift(`${tag}${id}${role ? `[${role}]` : ""}`);
      cur = cur.parentElement;
    }
    return parts.join(">");
  };

  const slotKeyFor = (el) => {
    const grp = groupKeyFor(el);
    const txt = (el.getAttribute("aria-label") || el.innerText || "").trim().replace(/\d+/g, "#").slice(0, 32);
    const href = el.tagName === "A" ? (el.getAttribute("href") || "").replace(/\d+/g, "#") : "";
    return `${grp}|${txt}|${href}`;
  };

  const interactiveSelector = [
    "a[href]",
    "button",
    "[role='button']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='switch']",
    "[role='checkbox']",
    "[role='option']",
    "summary",
    "input[type='submit']",
    "input[type='button']",
    "input[type='checkbox']",
    "input[type='radio']",
  ].join(",");

  const dialogs = Array.from(document.querySelectorAll("dialog[open], [role='dialog'], [aria-modal='true']")).filter(isVisible);
  const scopeRoot = dialogs.length > 0 ? dialogs[dialogs.length - 1] : document;
  const rawEls = Array.from(scopeRoot.querySelectorAll(interactiveSelector));

  const seenSlots = new Set();
  const groupBuckets = new Map();
  const belowFoldActions = [];

  for (const el of rawEls) {
    if (!isVisible(el)) continue;
    if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;

    let resolvedHref = null;
    if (el.tagName === "A") {
      const href = (el.getAttribute("href") || "").trim();
      if (!href || href.startsWith("mailto:") || href.startsWith("tel:") || href.startsWith("javascript:")) continue;
      try {
        const resolved = new URL(href, location.href);
        if (resolved.origin !== location.origin) continue;
        resolvedHref = resolved.pathname + resolved.search + resolved.hash;
      } catch {
        continue;
      }
    }

    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    if (r.bottom < -50 || r.right < -50) continue;

    const lbl = labelFor(el);
    // Item 6: Elements below 4000px are explicitly reported in `belowFoldActions` (never silently dropped!).
    const docTop = r.top + window.scrollY;
    if (docTop > 4000) {
      if (belowFoldActions.length < 30 && lbl) belowFoldActions.push(lbl);
      continue;
    }

    const slot = slotKeyFor(el);
    if (seenSlots.has(slot)) continue;
    seenSlots.add(slot);

    const groupKey = groupKeyFor(el);
    const action = {
      act: "click",
      label: lbl,
      selector: selectorFor(el),
      slot,
      groupKey,
      href: resolvedHref,
      isLink: el.tagName === "A",
    };
    if (!groupBuckets.has(groupKey)) groupBuckets.set(groupKey, []);
    groupBuckets.get(groupKey).push(action);
  }

  // Item 4: Interleave round-robin across groups!
  // Round 0 takes 1 representative from EVERY group (so 30 products NEVER starve the footer below!),
  // Round 1 takes the 2nd item from each group (so map.rs can test if 2 items give the same fingerprint),
  // Subsequent rounds take remaining items up to MAX_ACTIONS.
  const actions = [];
  const truncatedActions = [];
  const buckets = Array.from(groupBuckets.values());
  const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0);
  for (let round = 0; round < maxLen; round++) {
    for (const bucket of buckets) {
      if (round < bucket.length) {
        if (actions.length < MAX_ACTIONS) {
          actions.push(bucket[round]);
        } else if (truncatedActions.length < 30) {
          truncatedActions.push(bucket[round].label);
        }
      }
    }
  }

  const inputs = Array.from(scopeRoot.querySelectorAll("input[type='text'], input[type='search'], input:not([type]), textarea"));
  let addedInputs = 0;
  for (const el of inputs) {
    if (addedInputs >= 3) break;
    if (!isVisible(el) || el.disabled || el.readOnly) continue;
    if (el.value && el.value.trim().length > 0) continue;
    const r = el.getBoundingClientRect();
    if (r.top + window.scrollY > 4000) {
      const lbl = labelFor(el);
      if (belowFoldActions.length < 30 && lbl) belowFoldActions.push(lbl);
      continue;
    }
    actions.push({
      act: "type",
      label: labelFor(el),
      selector: selectorFor(el),
      value: "test",
      slot: slotKeyFor(el),
      groupKey: groupKeyFor(el),
      href: null,
      isLink: false,
    });
    addedInputs++;
  }

  const viteCss = Array.from(document.querySelectorAll("style[data-vite-dev-id]"))
    .map((s) => s.getAttribute("data-vite-dev-id"))
    .filter(Boolean);

  return {
    skeleton,
    routeKey,
    url: location.href,
    screen,
    loginDetected,
    serverError,
    compileError,
    viteCss,
    actions,
    truncatedActions,
    belowFoldActions,
  };
})()"##;

/// Locate an interactive element, scroll it into view, compute the center `(x, y)` of its
/// visible portion for real CDP `Input.dispatchMouseEvent` / `Input.insertText` (Item 1),
/// and inspect `document.elementFromPoint(x, y)` for definite occlusion `dead-click` (Item 2).
pub fn prepare_action_target_js(act: &str, selector: &str, label: &str) -> String {
    let sel_json = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".into());
    let lbl_json = serde_json::to_string(label).unwrap_or_else(|_| "\"\"".into());
    let act_json = serde_json::to_string(act).unwrap_or_else(|_| "\"click\"".into());
    format!(
        r#"(() => {{
  const act = {act_json};
  const selector = {sel_json};
  const label = {lbl_json};

  const isVisible = (el) => {{
    if (!el || el.nodeType !== 1) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity || "1") <= 0.01) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }};

  let el = null;
  if (selector) {{
    try {{
      const found = document.querySelector(selector);
      if (isVisible(found)) el = found;
    }} catch {{}}
  }}
  if (!el && label) {{
    const all = Array.from(document.querySelectorAll("a, button, [role='button'], [role='tab'], [role='menuitem'], [role='switch'], [role='checkbox'], [role='option'], summary, input, textarea"));
    el = all.find((c) => {{
      if (!isVisible(c)) return false;
      const t = (c.getAttribute("aria-label") || c.getAttribute("title") || c.getAttribute("placeholder") || c.innerText || c.textContent || "").trim().replace(/\s+/g, " ");
      return t === label || t.startsWith(label);
    }}) || null;
  }}
  if (!el) return {{ ok: false, error: "target not found: " + (label || selector) }};

  try {{ el.scrollIntoView({{ block: "center", inline: "nearest", behavior: "instant" }}); }} catch {{}}

  const r = el.getBoundingClientRect();
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  // Center of the VISIBLE portion intersected with viewport!
  const left = Math.max(0, r.left);
  const right = Math.min(vw, r.right);
  const top = Math.max(0, r.top);
  const bottom = Math.min(vh, r.bottom);
  if (right - left < 1 || bottom - top < 1) {{
    return {{ ok: false, error: "target outside viewport: " + (label || selector) }};
  }}
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;

  // Check exemptions from dead-click reporting: disabled, already selected, or link to current page.
  let isCurrentPageLink = false;
  if (el.tagName === "A") {{
    const href = el.getAttribute("href");
    if (href) {{
      try {{
        const resolved = new URL(href, location.href);
        if (resolved.pathname === location.pathname && resolved.search === location.search && resolved.hash === location.hash) {{
          isCurrentPageLink = true;
        }}
      }} catch {{}}
    }}
  }}
  const isDisabled = Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
  const isAlreadySelected =
    el.getAttribute("aria-selected") === "true" ||
    el.getAttribute("aria-current") === "page" ||
    el.getAttribute("aria-current") === "true" ||
    el.getAttribute("aria-pressed") === "true" ||
    (el.tagName === "INPUT" && el.type === "radio" && el.checked);
  const skipDeadCheck = isDisabled || isAlreadySelected || isCurrentPageLink;

  // Item 2: Definite occlusion check — if elementFromPoint(x, y) is neither el, inside el, nor an ancestor of el!
  let coveredBy = null;
  const topEl = document.elementFromPoint(x, y);
  if (topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el)) {{
    const cls = typeof topEl.className === "string" ? topEl.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    // A message (a toast, a request) that floats over the page and can be closed is not a dead button: the person closes
    // it and clicks. Such a button is left out, not reported.
    const note = topEl.closest('[role="alert"], [role="status"]');
    let layer = topEl;
    while (layer && getComputedStyle(layer).position !== "fixed") layer = layer.parentElement;
    if (note && layer && !layer.contains(el) && note.querySelector("button")) {{
      return {{ ok: false, error: "target under a message: " + (label || selector) }};
    }}
    coveredBy = topEl.id ? `#${{topEl.id}}` : (cls ? `${{topEl.tagName.toLowerCase()}}.${{cls}}` : topEl.tagName.toLowerCase());
  }}

  const pageRect = {{
    x: Math.round(r.left + window.scrollX),
    y: Math.round(r.top + window.scrollY),
    width: Math.round(r.width),
    height: Math.round(r.height),
  }};
  const source = globalThis.__frontEngine ? globalThis.__frontEngine.sourceFromElement(el) : null;

  const targetSig = `${{el.tagName}}#${{el.id || ""}}`;
  if (act === "type") {{
    try {{ el.focus(); el.select?.(); }} catch {{}}
  }}

  return {{
    ok: true,
    x,
    y,
    rect: pageRect,
    source,
    skipDeadCheck,
    coveredBy,
    targetSig,
  }};
}})()"#
    )
}
