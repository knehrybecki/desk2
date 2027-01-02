// What the `browser` tool (browser_tool.rs) does inside a page. Evaluated as `(this)(input)`.
// Returns text: "+" and the result, or "!" and what went wrong. Nothing here awaits: Rust polls.
(input) => {
  "use strict";
  const KEY = "__deskBrowser";
  const LIMIT = 14000;
  const PART = 20000;

  class Refusal extends Error {}
  const fail = (message) => {
    throw new Refusal(message);
  };

  const mem =
    window[KEY] ??
    (() => {
      const m = { next: 1, byRef: new Map(), byEl: new WeakMap(), changes: 0 };
      Object.defineProperty(window, KEY, { value: m });
      new MutationObserver((list) => (m.changes += list.length)).observe(document, {
        childList: true, subtree: true, attributes: true, characterData: true,
      });
      return m;
    })();

  const refOf = (el) => {
    let ref = mem.byEl.get(el);
    if (!ref) {
      ref = `${input.page}-${mem.next++}`;
      mem.byEl.set(el, ref);
      mem.byRef.set(ref, new WeakRef(el));
    }
    return ref;
  };

  // ── Text ──────────────────────────────────────────────────────────────
  const clean = (value, max = 160) => {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  /** Words are compared without case and Polish marks: "wyslij" finds "Wyślij". */
  const fold = (value) =>
    String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[łŁ]/g, "l").replace(/\s+/g, " ").trim().toLowerCase();

  // ── Tree: open shadow roots and frames of the same site are part of the page ──
  const parentOf = (node) => {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    return root.host ?? root.defaultView?.frameElement ?? null;
  };
  const within = (outer, node) => {
    for (let n = node; n; n = parentOf(n)) if (n === outer) return true;
    return false;
  };
  const frameDocument = (el) => {
    try {
      return el.contentDocument?.body ? el.contentDocument : null;
    } catch {
      return null;
    }
  };
  const kids = (node) => {
    if (node.shadowRoot) return node.shadowRoot.childNodes;
    if (node.tagName === "SLOT") {
      const given = node.assignedNodes();
      return given.length ? given : node.childNodes;
    }
    if (node.tagName === "IFRAME") return frameDocument(node) ? [frameDocument(node).body] : [];
    return node.childNodes;
  };

  // ── Place on the screen ───────────────────────────────────────────────
  const shifted = (doc, rect) => {
    let { left, top, right, bottom } = rect;
    for (let win = doc.defaultView; win && win !== window; win = win.parent) {
      const frame = win.frameElement;
      if (!frame) break;
      const at = frame.getBoundingClientRect();
      left += at.left + frame.clientLeft;
      right += at.left + frame.clientLeft;
      top += at.top + frame.clientTop;
      bottom += at.top + frame.clientTop;
    }
    return { left, top, right, bottom };
  };
  const box = (el) => shifted(el.ownerDocument, el.getBoundingClientRect());
  const onScreen = (r) =>
    Math.min(r.right, innerWidth) - Math.max(r.left, 0) > 1 && Math.min(r.bottom, innerHeight) - Math.max(r.top, 0) > 1;
  const middle = (r) => [
    (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2,
    (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2,
  ];
  const elementAt = (x, y) => {
    let el = document.elementFromPoint(x, y);
    for (let depth = 0; el && depth < 12; depth++) {
      const doc = el.tagName === "IFRAME" ? frameDocument(el) : null;
      const at = doc ? shifted(doc, { left: 0, top: 0, right: 0, bottom: 0 }) : null;
      const inner = doc
        ? doc.elementFromPoint(x - at.left, y - at.top)
        : el.shadowRoot?.elementFromPoint(...((o) => [x - o.left, y - o.top])(shifted(el.ownerDocument, { left: 0, top: 0, right: 0, bottom: 0 })));
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const visible = (el) => {
    if (!el.getClientRects().length) return false;
    const style = getComputedStyle(el);
    return style.visibility === "visible" && style.opacity !== "0";
  };
  const TOGGLE_KIND = /^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/;
  const isToggle = (kind) => TOGGLE_KIND.test(kind);
  const TOGGLE_SEL = 'input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"],[role="switch"],[role="menuitemcheckbox"],[role="menuitemradio"],[aria-checked]';
  const ICON_CLASS = /\b(material-icons|material-symbols|google-material-icons|mat-icon)\b/i;
  const isIcon = (el) =>
    el.getAttribute("aria-hidden") === "true" ||
    /^(MAT-ICON|MATERIAL-ICON|GMAT-ICON|M-ICON)$/i.test(el.tagName) ||
    (typeof el.className === "string" && ICON_CLASS.test(el.className));
  const isNestedControl = (el) =>
    /^(SELECT|TEXTAREA|BUTTON|INPUT)$/.test(el.tagName) ||
    /^(button|link|tooltip|menu|dialog)$/.test(roleOf(el)) ||
    (el.tagName === "A" && el.hasAttribute("href"));
  const isHiddenStyle = (el) => {
    const style = getComputedStyle(el);
    return style.display === "none" || style.visibility === "hidden";
  };
  const hasToggleInside = (el) =>
    Boolean(el.querySelector(TOGGLE_SEL) || el.shadowRoot?.querySelector(TOGGLE_SEL));
  const singleToggleHost = (el, maxDepth = 4, avoidNested = false) => {
    const STOP = /^(HTML|BODY|MAIN|FORM|TABLE|TBODY|THEAD|TFOOT|UL|OL|SECTION|DIALOG|ARTICLE|NAV)$/;
    let cur = parentOf(el);
    for (let depth = 0; cur && depth < maxDepth; depth++, cur = parentOf(cur)) {
      if (STOP.test(cur.tagName)) break;
      const count = cur.querySelectorAll(TOGGLE_SEL).length + (cur.shadowRoot?.querySelectorAll(TOGGLE_SEL).length ?? 0);
      if (count > 1) break;
      const r = cur.getBoundingClientRect();
      if (!visible(cur) || r.width <= 1 || r.height <= 1) continue;
      if (avoidNested && cur.querySelector("button,a[href],[role='button'],[role='link']")) continue;
      return cur;
    }
    return null;
  };
  /** A styled checkbox is often invisible: its visual box, label, or row is what the person sees and clicks. */
  const faceOf = (el) => {
    const r = el.getBoundingClientRect();
    if (visible(el) && r.width > 1 && r.height > 1) return el;
    const toggle = isToggle(kindOf(el));
    if (toggle) {
      const compact = singleToggleHost(el, 2, true);
      if (compact) return compact;
    }
    const label = el.labels ? ([...el.labels].find(visible) ?? null) : null;
    if (label) return label;
    if (toggle) {
      const root = el.getRootNode();
      const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
      for (const id of by) {
        const target = root.getElementById?.(id);
        if (target && visible(target)) return target;
      }
      return singleToggleHost(el, 4, false);
    }
    return null;
  };
  /** Something else lies on top of the element, for example a cookie banner. */
  const coverOf = (el, rect) => {
    if (!onScreen(rect)) return null;
    const hit = elementAt(...middle(rect));
    if (!hit || within(el, hit) || within(hit, el)) return null;
    const label = hit.closest?.("label");
    return label && label.control === el ? null : hit;
  };

  // ── Controls ──────────────────────────────────────────────────────────
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "LINK", "META", "OBJECT", "EMBED", "SVG", "svg", "CANVAS", "BR", "HR", "DATALIST"]);
  const ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
    "option", "combobox", "textbox", "searchbox", "slider", "spinbutton", "treeitem",
  ]);
  const FIELDS = {
    checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button",
    range: "slider", file: "file field", password: "password field", hidden: "", date: "date field", time: "time field",
    "datetime-local": "date field", month: "date field", week: "date field", color: "color field",
  };
  const roleOf = (el) => (el.getAttribute("role") ?? "").trim().split(/\s+/)[0].toLowerCase();
  /** What a person can do with the element; "" for plain content. */
  const kindOf = (el) => {
    const role = roleOf(el);
    switch (el.tagName) {
      case "INPUT": return ROLES.has(role) && role !== "textbox" && !FIELDS[el.type] ? role : (FIELDS[el.type] ?? "text field");
      case "TEXTAREA": return "text field";
      case "SELECT": return "select";
      case "BUTTON": case "SUMMARY": return ROLES.has(role) ? role : "button";
      case "A": case "AREA": if (el.hasAttribute("href")) return ROLES.has(role) ? role : "link"; break;
      case "LABEL": case "HTML": case "BODY": case "MAIN": return "";
    }
    if (ROLES.has(role)) return role;
    if (el.hasAttribute("aria-checked")) return "checkbox";
    if (el.isContentEditable && !parentOf(el)?.isContentEditable) return "text field";
    const pointer = () => getComputedStyle(el).cursor === "pointer" && getComputedStyle(parentOf(el) ?? el).cursor !== "pointer";
    if (!el.hasAttribute("onclick") && !(el.hasAttribute("tabindex") && el.tabIndex >= 0) && !pointer()) return "";
    // A wrapper around a real checkbox/radio/switch is not a separate clickable control.
    if (hasToggleInside(el)) return "";
    // A whole section that reacts to clicks is content, not one button.
    return (el.textContent ?? "").length > 300 || el.querySelectorAll("a[href],button,input,select,textarea,h1,h2,h3").length > 3 ? "" : "clickable";
  };
  const textOf = (el) => el.innerText ?? el.textContent ?? "";
  /** The words of a label or control without nested controls, hidden text, or icon-font ligatures. */
  const labelText = (root) => {
    let out = "";
    const add = (node) => {
      for (const child of kids(node)) {
        if (child.nodeType === 3) out += child.data;
        else if (child.nodeType === 1) {
          if (SKIP.has(child.tagName) || isIcon(child) || isNestedControl(child) || isHiddenStyle(child)) continue;
          const style = getComputedStyle(child);
          add(child);
          if (!/^(inline|contents)/.test(style.display)) out += " ";
        }
      }
    };
    add(root);
    return out;
  };
  const toggleRowText = (el) => {
    let cur = singleToggleHost(el, 4, false);
    for (let i = 0; i < 3 && cur; i++) {
      const text = clean(labelText(cur));
      if (text) return text;
      const next = singleToggleHost(cur, 1, false);
      if (!next || next === cur) break;
      cur = next;
    }
    return "";
  };
  const nameOf = (el) => {
    const root = el.getRootNode();
    const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
    const named = clean(by.map((id) => {
      const target = root.getElementById?.(id);
      return target ? labelText(target) : "";
    }).join(" ")) || clean(el.getAttribute("aria-label"));
    if (named) return named;
    if (el.matches("input,select,textarea")) {
      const label = clean([...(el.labels ?? [])].map(labelText).join(" "));
      if (label) return label;
      if (isToggle(kindOf(el))) {
        const row = toggleRowText(el);
        if (row) return row;
      }
      if (/^(button|submit|reset)$/.test(el.type)) return clean(el.value) || el.type;
      return clean(el.getAttribute("placeholder") || el.title || el.alt || el.name);
    }
    if (el.tagName === "IMG") return clean(el.alt || el.title);
    const cleanOwn = clean(labelText(el));
    if (cleanOwn) return cleanOwn;
    if (isToggle(kindOf(el))) {
      const row = toggleRowText(el);
      if (row) return row;
    }
    const inner = el.querySelector("img[alt]:not([alt='']),[aria-label],svg title,[title]");
    const hidden = inner && (inner.getAttribute("alt") || inner.getAttribute("aria-label") || inner.getAttribute("title") || inner.textContent);
    return clean(el.title || hidden || el.getAttribute("placeholder") || el.getAttribute("data-placeholder") || textOf(el));
  };
  const toggleState = (el) => {
    if (el.tagName === "INPUT" && /^(checkbox|radio)$/.test(el.type)) return el.checked ? "checked" : "not checked";
    const aria = el.getAttribute("aria-checked");
    if (aria === "true") return "checked";
    if (aria === "false") return "not checked";
    if (aria === "mixed") return "mixed";
    return null;
  };
  const focused = () => {
    let el = document.activeElement;
    for (let depth = 0; el && depth < 12; depth++) {
      const inner = el.shadowRoot?.activeElement ?? (el.tagName === "IFRAME" ? frameDocument(el)?.activeElement : null);
      if (!inner) break;
      el = inner;
    }
    return el === document.body ? null : el;
  };
  const stateOf = (el, kind) => {
    const out = [];
    const aria = (key) => el.getAttribute(`aria-${key}`);
    if (kind === "password field") out.push(el.value ? "filled" : "empty");
    else if (kind === "file field") out.push(el.files?.length ? `${el.files.length} chosen` : "empty");
    else if (el.tagName === "SELECT") {
      out.push(`= "${clean(el.selectedOptions[0]?.label ?? "")}"`);
      const labels = [...el.options].map((o) => clean(o.label, 40)).filter(Boolean);
      out.push(`options: ${labels.slice(0, 10).join(" | ")}${labels.length > 10 ? ` | … (${labels.length})` : ""}`);
    } else if (/^(checkbox|radio)$/.test(el.type) && el.tagName === "INPUT") out.push(el.checked ? "checked" : "not checked");
    else if (/field|slider|combobox|searchbox|textbox|spinbutton/.test(kind)) {
      const value = clean(el.value ?? (el.isContentEditable ? textOf(el) : aria("valuetext") ?? aria("valuenow")), 200);
      if (value) out.push(`= "${value}"`);
    }
    if (aria("checked") && el.tagName !== "INPUT") out.push(aria("checked") === "true" ? "checked" : "not checked");
    if (aria("expanded")) out.push(aria("expanded") === "true" ? "open" : "closed");
    if (aria("selected") === "true" || aria("pressed") === "true" || (aria("current") && aria("current") !== "false")) out.push("selected");
    if (el.disabled || aria("disabled") === "true") out.push("disabled");
    if (aria("invalid") === "true") out.push("invalid");
    if (el === focused()) out.push("focused");
    return out.join(", ");
  };
  const describe = (el) => {
    const kind = kindOf(el);
    let name = nameOf(el);
    if (!name && el.href) {
      try {
        name = clean(new URL(el.href).pathname, 80);
      } catch { /* an address like "javascript:" says nothing */ }
    }
    return `${kind || el.tagName.toLowerCase()} "${name}"`;
  };

  // ── Outline: headings, texts and controls in reading order ────────────
  const outline = (screen) => {
    const items = [];
    const inline = [];
    let words = "";
    let place = null;
    let owner = null;
    let links = false;
    const flush = () => {
      // A cut line must not lose the refs in it.
      const line = clean(words, links ? 4000 : 600);
      if (line && owner) items.push({ line, el: owner, face: owner, rect: place, control: false });
      words = "";
      place = null;
      owner = null;
      links = false;
    };
    /** A link inside a sentence stays in it: "See [3-12: the terms] first". */
    const weave = (el) => {
      const rect = box(el);
      if (screen && !onScreen(rect)) return;
      words += `[${refOf(el)}: ${nameOf(el)}]`;
      inline.push({ line: "", el, face: el, rect, control: true });
      owner ??= el;
      place ??= rect;
      links = true;
    };
    const add = (el, line, control) => {
      const face = control ? faceOf(el) : el;
      if (!face) return;
      const rect = box(face);
      if (screen && !onScreen(rect)) return;
      flush();
      items.push({ line, el, face, rect, control });
    };
    const text = (node) => {
      if (!node.data.trim()) {
        words += " ";
        return;
      }
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      const rect = shifted(node.ownerDocument, range.getBoundingClientRect());
      if (rect.right - rect.left < 1 || (screen && !onScreen(rect))) return;
      const el = node.parentElement ?? node.getRootNode().host;
      if (!el || getComputedStyle(el).visibility !== "visible" || el.closest("label")?.control || isIcon(el)) return;
      words += node.data;
      owner ??= el;
      place ??= rect;
    };
    const walk = (node, bare) => {
      for (const child of kids(node)) {
        if (items.length > 4000) return;
        if (child.nodeType === 3) {
          if (!bare) text(child);
          continue;
        }
        if (child.nodeType !== 1 || SKIP.has(child.tagName)) continue;
        const style = getComputedStyle(child);
        const hiddenToggle =
          style.display === "none" &&
          child.tagName === "INPUT" &&
          /^(checkbox|radio)$/.test(child.type) &&
          !child.closest("[hidden]") &&
          faceOf(child);
        if ((style.display === "none" && !hiddenToggle) || child.closest("details:not([open]) > :not(summary)")) continue;
        const block = !/^(inline|contents)/.test(style.display);
        if (block && !bare) flush();
        let kind = kindOf(child);
        // A nameless box that only reacts to clicks says nothing to anybody.
        if (kind === "clickable" && !nameOf(child)) kind = "";
        if (kind === "link" && style.display === "inline" && !bare && words.trim() && nameOf(child) && visible(child)) {
          weave(child);
        } else if (kind) {
          const state = stateOf(child, kind);
          if (faceOf(child)) add(child, `[${refOf(child)}] ${describe(child)}${state ? ` ${state}` : ""}`, true);
          // A card that is one link can still hold its own buttons.
          if (child.tagName !== "SELECT") walk(child, true);
        } else if (/^H[1-6]$/.test(child.tagName) || roleOf(child) === "heading") {
          const title = clean(textOf(child), 200);
          const before = items.length;
          if (title && visible(child) && !bare) add(child, `# ${title}`, false);
          const own = items.length;
          walk(child, true);
          // A heading that is a link is one line.
          if (own > before && items.length === own + 1 && nameOf(items[own].el) === clean(title)) {
            items[own].line = `# ${items[own].line}`;
            items.splice(before, 1);
          }
        } else if (child.tagName === "IMG") {
          const alt = clean(child.alt);
          if (alt && !bare && child.getBoundingClientRect().width >= 24) add(child, `image "${alt}"`, false);
        } else if (child.tagName === "IFRAME" && !frameDocument(child)) {
          const size = child.getBoundingClientRect();
          if (!bare && size.width > 80 && size.height > 40 && visible(child)) {
            let host = "";
            try {
              host = new URL(child.src).host;
            } catch { /* a frame without an address */ }
            add(child, `(a frame of another site${host ? `, ${host}` : ""}: only the person can use it)`, false);
          }
        } else if (child.tagName === "TR" && !child.querySelector("a[href],button,input,select,textarea")) {
          const cells = [...child.cells].map((c) => clean(textOf(c))).filter(Boolean);
          if (cells.length && !bare) add(child, cells.join(" | "), false);
        } else {
          walk(child, bare);
        }
        if (block && !bare) flush();
      }
    };
    walk(document.documentElement, false);
    flush();
    return { items, controls: [...items.filter((i) => i.control), ...inline] };
  };

  const list = (lines, more) => {
    const out = [];
    let size = 0;
    for (const line of lines) {
      size += line.length + 1;
      if (size > LIMIT) {
        out.push(`(${lines.length - out.length} more lines: ${more})`);
        break;
      }
      out.push(line);
    }
    return out.join("\n");
  };
  const position = () => {
    const height = document.scrollingElement?.scrollHeight ?? innerHeight;
    const screens = Math.max(1, Math.ceil(height / Math.max(1, innerHeight) - 0.1));
    return screens === 1 ? "The whole page fits on the screen." : `Screen ${Math.min(screens, Math.round(scrollY / innerHeight) + 1)} of ${screens}.`;
  };

  /** The panels under the middle of the screen that scroll on their own, then the page. */
  const scrollers = () => {
    const out = [];
    for (let n = elementAt(innerWidth / 2, innerHeight / 2); n; n = parentOf(n)) {
      if (n.scrollHeight > n.clientHeight + 4 && /auto|scroll|overlay/.test(getComputedStyle(n).overflowY)) out.push(n);
    }
    const page = document.scrollingElement ?? document.documentElement;
    return out.includes(page) ? out : [...out, page];
  };

  const snapshot = () => {
    const { items } = outline(true);
    const covered = new Set(items.filter((i) => coverOf(i.face, i.rect)));
    const free = items.filter((i) => !covered.has(i));
    const over = covered.size > 5 && covered.size > items.length * 0.3 && free.length > 1;
    const lines = (over ? free : items).map((i) => i.line);
    const [panel, ...outer] = scrollers();
    if (outer.length && panel.scrollTop + panel.clientHeight < panel.scrollHeight - 4) lines.push("(The part in the middle of the screen goes on below: scroll.)");
    if (over) lines.push(`(This covers the rest of the page: ${covered.size} lines are under it. Answer or close it first.)`);
    return `${position()}\n${list(lines, "scroll, or use find") || "(nothing readable on this screen)"}`;
  };

  const find = () => {
    const words = fold(input.text);
    if (!words) fail("Give the words to look for in text.");
    const hits = outline(false).items.filter((i) => fold(i.line).includes(words));
    if (!hits.length) return `Nothing on the page contains "${clean(input.text)}".`;
    const side = (r) => (r.bottom <= 0 ? " (above the screen)" : r.top >= innerHeight ? " (below the screen)" : "");
    return list(hits.slice(0, 40).map((i) => i.line + side(i.rect)), "use more exact words") + (hits.length > 40 ? `\n(${hits.length - 40} more)` : "");
  };

  const pageText = () => {
    const parts = [document.body?.innerText ?? ""];
    for (const frame of document.querySelectorAll("iframe")) {
      const inner = frameDocument(frame)?.body.innerText;
      if (inner?.trim() && visible(frame)) parts.push(inner);
    }
    return parts.join("\n\n").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  };
  const read = () => {
    const text = pageText();
    const from = Math.max(0, input.from ?? 0);
    const part = text.slice(from, from + PART);
    if (!part) return from ? "There is no more text." : "(the page has no text)";
    const end = from + part.length;
    return end < text.length ? `${part}\n(characters ${from}–${end} of ${text.length}: go on with from: ${end})` : part;
  };

  // ── Acting ────────────────────────────────────────────────────────────
  const target = () => {
    if (input.ref) {
      const el = mem.byRef.get(String(input.ref).replace(/[[\]]/g, ""))?.deref();
      if (!el?.isConnected) fail(`[${input.ref}] is not on this page any more. Take a new snapshot.`);
      return el;
    }
    const words = fold(input.text);
    if (!words) fail("Give ref from a snapshot, or the visible text of the element.");
    const rank = ({ name, near }) => (name === words ? 0 : name.startsWith(words) ? 2 : 4) + (near ? 0 : 1);
    const hits = outline(false)
      .controls.map((i) => ({ el: i.el, name: fold(nameOf(i.el)), near: onScreen(i.rect) }))
      .filter((i) => i.name.includes(words))
      .sort((a, b) => rank(a) - rank(b));
    if (!hits.length) fail(`No button, link or field is called "${clean(input.text)}". Use find or a snapshot.`);
    return hits[0].el;
  };
  const usable = (el) => {
    if (el.disabled || el.getAttribute("aria-disabled") === "true") fail(`${describe(el)} is disabled.`);
    return el;
  };
  const fire = (el, type, name, extra) =>
    el.dispatchEvent(new el.ownerDocument.defaultView[type](name, { bubbles: true, cancelable: true, composed: true, view: el.ownerDocument.defaultView, ...extra }));
  /** When Desk keeps the OS keyboard in another field, WebKit moves document.activeElement without firing blur/focus. */
  const syncFocus = (prev, next, blurred, focusedNow) => {
    if (prev && prev !== next && !blurred && prev.isConnected) {
      const view = prev.ownerDocument.defaultView;
      prev.dispatchEvent(new view.FocusEvent("blur", { bubbles: false, composed: true, relatedTarget: next }));
      prev.dispatchEvent(new view.FocusEvent("focusout", { bubbles: true, composed: true, relatedTarget: next }));
    }
    if (next && next !== prev && !focusedNow && next.isConnected) {
      const view = next.ownerDocument.defaultView;
      next.dispatchEvent(new view.FocusEvent("focus", { bubbles: false, composed: true, relatedTarget: prev }));
      next.dispatchEvent(new view.FocusEvent("focusin", { bubbles: true, composed: true, relatedTarget: prev }));
    }
  };
  const focusEl = (el) => {
    const prev = focused();
    if (prev === el) {
      el.focus({ preventScroll: true });
      return;
    }
    let blurred = false;
    let focusedNow = false;
    const onBlur = () => (blurred = true);
    const onFocus = () => (focusedNow = true);
    if (prev) prev.addEventListener("blur", onBlur, { once: true });
    el.addEventListener("focus", onFocus, { once: true });
    try {
      el.focus({ preventScroll: true });
    } finally {
      if (prev) prev.removeEventListener("blur", onBlur);
      el.removeEventListener("focus", onFocus);
    }
    syncFocus(prev, focused(), blurred, focusedNow);
  };
  const focus = (el) => {
    for (let n = el; n; n = parentOf(n)) {
      if (n.tabIndex >= 0 || n.isContentEditable) {
        focusEl(n);
        return;
      }
    }
  };
  const bring = (el) => el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  /** A button of the page may ask for a file. The system window for it would stop the whole app until someone answers. */
  const withoutFileWindow = (act) => {
    let asked = false;
    const isFile = (el) => el?.tagName === "INPUT" && el.type === "file";
    const stop = (event) => {
      if (!isFile(event.composedPath()[0])) return;
      event.preventDefault();
      asked = true;
    };
    const proto = HTMLInputElement.prototype;
    const { click: plain, showPicker } = proto;
    proto.click = function () {
      if (isFile(this)) asked = true;
      else plain.call(this);
    };
    proto.showPicker = function () {
      if (isFile(this)) asked = true;
      else showPicker?.call(this);
    };
    addEventListener("click", stop, true);
    try {
      act();
    } finally {
      // Some pages open it a moment after the click.
      setTimeout(() => {
        removeEventListener("click", stop, true);
        Object.assign(proto, { click: plain, showPicker });
      }, 800);
    }
    return asked;
  };

  const isInsideNestedControl = (node, limit, targetEl) => {
    for (let n = node; n && n !== limit && n !== targetEl; n = parentOf(n)) {
      if (isNestedControl(n)) return true;
    }
    return false;
  };

  const click = () => {
    const el = usable(target());
    asChecked();
    const kind = kindOf(el);
    const toggle = isToggle(kind);
    const beforeState = toggle ? toggleState(el) : null;
    const said = describe(el);
    if (el.tagName === "SELECT") fail(`${said}: use the action select with value.`);
    if (el.tagName === "INPUT" && el.type === "file") fail(`${said}: only the person can choose a file. Ask them to do it in the browser beside the chat.`);
    if (el.tagName === "INPUT" && /date|time|month|week|color/.test(el.type)) {
      focusEl(el);
      return `Focused ${said}. Use the action type to fill it in.`;
    }
    const face = faceOf(el) ?? el;
    bring(face);
    const rect = box(face);
    const cover = coverOf(face, rect);
    const elRect = el.getBoundingClientRect();
    let spot;
    let own;
    if (toggle && el.tagName === "INPUT" && /^(checkbox|radio)$/.test(el.type) && elRect.width > 1 && elRect.height > 1) {
      // Hit the actual input box directly instead of the middle of a wide row or label.
      spot = el;
      own = elRect;
    } else {
      const hit = cover ? null : elementAt(...middle(rect));
      if (hit && within(face, hit) && !isInsideNestedControl(hit, face, el)) {
        spot = hit;
      } else if (hit && isInsideNestedControl(hit, face, el)) {
        // Middle of the row landed on an inner button/link (e.g. a help icon): click near the leading edge or on el itself.
        const edge = elementAt(rect.left + Math.min(12, Math.max(2, (rect.right - rect.left) / 4)), (rect.top + rect.bottom) / 2);
        spot = edge && within(face, edge) && !isInsideNestedControl(edge, face, el) ? edge : el;
      } else {
        spot = face;
      }
      own = spot.getBoundingClientRect();
      if (own.width <= 1 || own.height <= 1) own = face.getBoundingClientRect();
    }
    const mouse = { clientX: own.left + own.width / 2, clientY: own.top + own.height / 2, button: 0, detail: 1 };
    const pointer = { ...mouse, pointerId: 1, isPrimary: true, pointerType: "mouse" };
    fire(spot, "PointerEvent", "pointerover", pointer);
    fire(spot, "MouseEvent", "mouseover", mouse);
    fire(spot, "PointerEvent", "pointermove", pointer);
    fire(spot, "MouseEvent", "mousemove", mouse);
    fire(spot, "PointerEvent", "pointerdown", { ...pointer, buttons: 1 });
    if (fire(spot, "MouseEvent", "mousedown", { ...mouse, buttons: 1 })) focus(toggle ? el : spot);
    fire(spot, "PointerEvent", "pointerup", pointer);
    fire(spot, "MouseEvent", "mouseup", mouse);
    const beforeClick = focused();
    let clickBlurred = false;
    let clickFocused = false;
    const onClickBlur = () => (clickBlurred = true);
    const onClickFocus = () => (clickFocused = true);
    const clickDoc = spot.ownerDocument;
    clickDoc.addEventListener("blur", onClickBlur, true);
    clickDoc.addEventListener("focus", onClickFocus, true);
    let askedFile = false;
    let clickAllowed = true;
    let reached = false;
    const onReach = () => (reached = true);
    if (toggle) el.addEventListener("click", onReach, false);
    try {
      askedFile = withoutFileWindow(() => {
        clickAllowed = fire(spot, "MouseEvent", "click", mouse);
      });
    } finally {
      if (toggle) el.removeEventListener("click", onReach, false);
      clickDoc.removeEventListener("blur", onClickBlur, true);
      clickDoc.removeEventListener("focus", onClickFocus, true);
    }
    // Only fall back to el.click() when the click event never actually reached el (e.g. wrapper div around hidden input).
    if (!askedFile && toggle && !reached && clickAllowed) {
      askedFile = withoutFileWindow(() => el.click());
    }
    syncFocus(beforeClick, focused(), clickBlurred, clickFocused);
    if (askedFile) {
      return `Clicked ${said}. It asks for a file, and only the person can choose one: ask them to do it in the browser beside the chat.`;
    }
    const coverNote = cover ? ` It was under ${describe(cover)}, so a person could not click it now.` : "";
    if (toggle) {
      const afterState = toggleState(el);
      if (afterState !== null) {
        if (beforeState !== null && afterState === beforeState) {
          return { pending: { kind: "click", ref: refOf(el), said, before: beforeState, cover: coverNote, fallback: false } };
        }
        return `Clicked ${said}. Now ${afterState}.${coverNote}`;
      }
    }
    return `Clicked ${said}.${coverNote}`;
  };

  const assign = (el, value) => {
    const view = el.ownerDocument.defaultView;
    const type = el.tagName === "TEXTAREA" ? view.HTMLTextAreaElement : el.tagName === "SELECT" ? view.HTMLSelectElement : view.HTMLInputElement;
    // Past the setter a framework puts on the element itself, so that it sees the change.
    Object.getOwnPropertyDescriptor(type.prototype, "value").set.call(el, value);
  };
  // Not form.elements: it leaves the buttons made of a picture out.
  const sendsOf = (form) => [...form.getRootNode().querySelectorAll("button,input")].filter((b) => b.form === form && /^(submit|image)$/.test(b.type));
  const sendOf = (form) => sendsOf(form).find((b) => !b.disabled);
  /**
   * All names of the button a step is about to press, one in a line, for the safety brake (browser_tool.rs). While no
   * button of a form can be pressed yet, it is the one that typing may wake up.
   */
  const pressed = () => {
    let el = input.of === "click" || (input.of === "type" && input.ref) ? target() : focused();
    if (input.of === "type") {
      el = el?.control ?? el;
      if (el && !el.isContentEditable && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) el = el.querySelector("input:not([type=hidden]),textarea");
    }
    if (input.of === "type" || input.of === "enter") {
      if (el?.tagName === "INPUT") el = el.form && (sendOf(el.form) ?? sendsOf(el.form)[0]);
      else if (!/^(A|BUTTON|SUMMARY)$/.test(el?.tagName) && roleOf(el ?? document.body) !== "button") el = null;
    }
    if (!el) return "";
    el = el.closest("button,[role=button]") ?? el;
    // A link only leads to a page, unless the site made a button of it.
    const link = el.tagName === "A" && /^https?:/.test(el.href) && !/#$/.test(el.href);
    if (link && roleOf(el) !== "button" && !el.hasAttribute("onclick") && !el.hasAttribute("data-method")) return "";
    // Only buttons have their name in the value; in a field it is what somebody wrote.
    const value = /^(button|submit|reset)$/.test(el.type) ? el.value : "";
    // A whole card that reacts to clicks has a text, not a name.
    const button = /^(BUTTON|INPUT|SUMMARY)$/.test(el.tagName) || roleOf(el) === "button";
    const names = [nameOf(el), textOf(el), value, el.title, el.alt].map((name) => clean(name));
    return [...new Set(names)].filter((name) => name && (button || name.split(" ").length <= 8)).join("\n");
  };
  /** Nothing but the button Desk has checked is pressed: the page may have changed since, also through the typing of this step. */
  const asChecked = () => {
    const same = () => pressed() === input.pressed && (!input.address || new URL(input.address).host === location.host);
    if (input.of && !same()) fail("The page has changed since Desk checked this button, so it was not pressed. Take a new snapshot, then press it.");
  };
  const enter = (el) => {
    asChecked();
    const go = fire(el, "KeyboardEvent", "keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    if (go) fire(el, "KeyboardEvent", "keypress", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    if (go && el.isConnected) {
      if (el.tagName === "TEXTAREA" || el.isContentEditable) el.ownerDocument.execCommand("insertLineBreak");
      else if (el.tagName === "INPUT" && el.form) {
        const send = sendOf(el.form);
        if (send) send.click();
        else el.form.requestSubmit();
      } else if (/^(A|BUTTON|SUMMARY)$/.test(el.tagName)) el.click();
    }
    if (el.isConnected) fire(el, "KeyboardEvent", "keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
  };
  const type = () => {
    let el = input.ref ? target() : focused();
    if (!el) fail("No field is focused: give the ref of one.");
    el = usable(el.control ?? el);
    const value = String(input.text ?? "");
    const editable = el.isContentEditable;
    if (el.tagName === "SELECT") fail(`${describe(el)}: use the action select with value.`);
    if (!editable && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
      const inner = el.querySelector("input:not([type=hidden]),textarea,[contenteditable=''],[contenteditable=true]");
      if (!inner) fail(`${describe(el)} is not a field.`);
      input.ref = refOf(inner);
      return type();
    }
    if (el.readOnly) fail(`${describe(el)} is read-only.`);
    bring(el);
    focusEl(el);
    const doc = el.ownerDocument;
    if (editable) doc.defaultView.getSelection().selectAllChildren(el);
    else if (el.select) el.select();
    const last = value.slice(-1);
    fire(el, "KeyboardEvent", "keydown", { key: last || "Backspace" });
    // The editor's own path first: it keeps undo and raises the events a site waits for.
    let done = false;
    try {
      done = value ? doc.execCommand("insertText", false, value) : doc.execCommand("delete");
    } catch { /* not an editable field for the engine */ }
    if (!editable && el.value !== value) {
      assign(el, value);
      fire(el, "InputEvent", "input", { data: value, inputType: "insertText" });
    } else if (editable && !done) {
      el.textContent = value;
      fire(el, "InputEvent", "input", { data: value, inputType: "insertText" });
    }
    fire(el, "KeyboardEvent", "keyup", { key: last || "Backspace" });
    if (!editable) fire(el, "Event", "change");
    const said = describe(el);
    const kept = editable ? textOf(el) : el.value;
    if (input.submit) enter(el);
    if (el.type === "password") return `Filled ${said}.`;
    return clean(kept) === clean(value) ? `Typed into ${said}.` : `${said} now holds "${clean(kept)}", not the whole text.`;
  };

  const press = () => {
    const key = String(input.key ?? "");
    const el = focused() ?? document.body;
    const doc = el.ownerDocument;
    if (!key) fail("Give key, for example Enter or Escape.");
    if (key === "Enter") {
      enter(el);
      return "Pressed Enter.";
    }
    const isSpace = key === "Space" || key === " ";
    if (isSpace) asChecked();
    const init = isSpace
      ? { key: " ", code: "Space", keyCode: 32, which: 32 }
      : { key, code: key.length === 1 ? "" : key };
    const kind = kindOf(el);
    const toggle = isToggle(kind);
    const beforeState = toggle ? toggleState(el) : null;
    const go = fire(el, "KeyboardEvent", "keydown", init);
    if (go) {
      const page = Math.round(innerHeight * 0.85);
      if (key === "Escape") [...document.querySelectorAll("dialog[open]")].pop()?.close();
      else if (key === "Tab") {
        const stops = outline(false)
          .controls.map((i) => i.el)
          .filter((stop) => stop.tabIndex >= 0 && !stop.disabled && stop.getAttribute("aria-disabled") !== "true" && getComputedStyle(stop).display !== "none")
          .sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
        const next = stops[stops.indexOf(el) + 1] ?? stops[0];
        if (next) focusEl(next);
      } else if (key === "PageDown" || key === "PageUp") scrollBy({ top: key === "PageDown" ? page : -page, behavior: "instant" });
      else if (key === "Home" || key === "End") {
        if (!/^(INPUT|TEXTAREA)$/.test(el.tagName)) scrollTo({ top: key === "End" ? document.scrollingElement.scrollHeight : 0, behavior: "instant" });
      } else if (key === "Backspace" || key === "Delete") doc.execCommand(key === "Delete" ? "forwardDelete" : "delete");
      else if (isSpace && ((el.tagName === "BUTTON") || (el.tagName === "INPUT" && /button|submit|checkbox|radio/.test(el.type)))) {
        // Native browser default action for Space on buttons/inputs happens on keyup unless keydown was prevented.
      } else if (isSpace && toggle) {
        // Custom ARIA toggle: let keyup finish and let Rust wait briefly before any fallback click.
      } else if (init.key.length === 1) doc.execCommand("insertText", false, init.key);
    }
    fire(el, "KeyboardEvent", "keyup", init);
    const nativeSpaceControl =
      el.tagName === "BUTTON" || (el.tagName === "INPUT" && /button|submit|checkbox|radio/.test(el.type));
    if (isSpace && go && el.isConnected && nativeSpaceControl) {
      el.click();
    }
    if (isSpace && toggle) {
      const afterState = toggleState(el);
      if (afterState !== null) {
        if (beforeState !== null && afterState === beforeState) {
          return {
            pending: {
              kind: "space",
              ref: refOf(el),
              said: describe(el),
              before: beforeState,
              cover: "",
              fallback: go && el.isConnected && !nativeSpaceControl,
            },
          };
        }
        return `Pressed Space. ${describe(el)} is now ${afterState}.`;
      }
    }
    return `Pressed ${key}.`;
  };

  const select = () => {
    const el = usable(target());
    if (el.tagName !== "SELECT") fail(`${describe(el)} is not a list to choose from: click it, then click the choice.`);
    const wanted = fold(input.value);
    const options = [...el.options];
    const option =
      options.find((o) => fold(o.label) === wanted || o.value === input.value) ?? (wanted ? options.find((o) => fold(o.label).includes(wanted)) : null);
    if (!option) fail(`No such choice. Options: ${options.slice(0, 40).map((o) => clean(o.label, 40)).join(" | ")}`);
    bring(el);
    assign(el, option.value);
    if (el.value !== option.value || el.selectedOptions[0] !== option) option.selected = true;
    fire(el, "Event", "input");
    fire(el, "Event", "change");
    return `Chose "${clean(option.label)}" in ${describe(el)}.`;
  };

  const scroll = () => {
    if (input.ref || (input.text && !input.to)) {
      bring(target());
      return "Scrolled to the element.";
    }
    const to = input.to ?? "down";
    // The part under the middle of the screen moves: many apps scroll a panel, not the page.
    for (const el of scrollers()) {
      const before = el.scrollTop;
      const step = Math.max(80, Math.min(el.clientHeight, innerHeight) * 0.85);
      el.scrollTo({ top: to === "top" ? 0 : to === "bottom" ? el.scrollHeight : before + (to === "up" ? -step : step), behavior: "instant" });
      if (Math.abs(el.scrollTop - before) > 1) return `Scrolled ${to}.`;
    }
    return to === "up" || to === "top" ? "Already at the top." : "Already at the end.";
  };

  // ── Replay & Trace helpers (stable semantic descriptors, zero ephemeral refs) ──
  const VOLATILE_ID = /^(?::r[0-9a-z]+:|(?:ember|mui|radix|react|headlessui|select2|ng|v|el|id|uid|uid_|auto)[-_]?\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{12,})$/i;
  const stableIdOf = (el) => {
    for (const attr of ["data-testid", "data-test", "data-cy", "name", "id"]) {
      const raw = clean(el.getAttribute?.(attr) ?? "", 80);
      if (!raw || /\s/.test(raw) || VOLATILE_ID.test(raw) || /\d{6,}/.test(raw)) continue;
      return raw;
    }
    return "";
  };
  const canonicalRole = (el) => {
    const kind = kindOf(el);
    if (kind === "password field" || (el.tagName === "INPUT" && el.type === "password")) return "AXSecureTextField";
    switch (kind) {
      case "button": case "clickable": return "AXButton";
      case "link": return "AXLink";
      case "checkbox": return "AXCheckBox";
      case "radio": return "AXRadioButton";
      case "switch": return "AXSwitch";
      case "tab": return "AXTab";
      case "menuitem": case "menuitemcheckbox": case "menuitemradio": return "AXMenuItem";
      case "select": case "combobox": return "AXPopUpButton";
      case "searchbox": return "AXSearchField";
      case "slider": return "AXSlider";
      case "text field": case "textbox": case "date field": case "time field": case "spinbutton": case "color field":
        return el.tagName === "TEXTAREA" ? "AXTextArea" : "AXTextField";
      default:
        return "AXButton";
    }
  };
  const isSecretField = (el) => {
    if (!el) return false;
    if (el.tagName === "INPUT" && el.type === "password") return true;
    const ac = String(el.getAttribute?.("autocomplete") ?? "").toLowerCase();
    if (/(password|one-time-code|cc-number|cc-csc|cc-exp)/.test(ac)) return true;
    return el.getAttribute?.("data-sensitive") === "true";
  };
  const landmarkPath = (el) => {
    const out = [];
    const LANDMARKS = new Set(["FORM", "DIALOG", "NAV", "MAIN", "FIELDSET", "SECTION", "ARTICLE", "TABLE", "HEADER", "FOOTER", "ASIDE"]);
    for (let n = parentOf(el); n && out.length < 3; n = parentOf(n)) {
      const role = roleOf(n);
      if (role && /^(form|dialog|alertdialog|navigation|main|region|table|group|tabpanel|menu)$/.test(role)) {
        out.push(role);
      } else if (LANDMARKS.has(n.tagName)) {
        out.push(n.tagName.toLowerCase());
      }
    }
    return out;
  };
  const isModalEl = (el) => Boolean(el?.closest?.("dialog[open],[role='dialog'],[role='alertdialog'],[aria-modal='true']"));
  const fieldHash = (s) => {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  };
  const neighborNames = (el, allControls) => {
    const ownName = fold(nameOf(el));
    const r = box(faceOf(el) ?? el);
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    const candidates = [];
    for (const item of allControls) {
      const other = item.el;
      if (other === el || within(other, el) || within(el, other)) continue;
      const k = kindOf(other);
      if (!k || k === "link" || k === "clickable") continue;
      const nm = nameOf(other);
      if (!nm || fold(nm) === ownName) continue;
      const or = item.rect;
      const dist = Math.hypot((or.left + or.right) / 2 - cx, (or.top + or.bottom) / 2 - cy);
      candidates.push([dist, nm]);
    }
    candidates.sort((a, b) => a[0] - b[0]);
    const seen = new Set();
    const out = [];
    for (const [, nm] of candidates) {
      const f = fold(nm);
      if (seen.has(f)) continue;
      seen.add(f);
      out.push(nm);
      if (out.length >= 3) break;
    }
    return out;
  };
  const describeTarget = (el) => {
    const { controls } = outline(false);
    const primary = nameOf(el);
    const names = [];
    const pushName = (v) => {
      const c = clean(v, 160);
      if (c && !names.some((n) => fold(n) === fold(c))) names.push(c);
    };
    pushName(primary);
    pushName(el.getAttribute?.("aria-label"));
    pushName(el.getAttribute?.("placeholder"));
    const secret = isSecretField(el);
    const kind = kindOf(el);
    const ts = isToggle(kind) ? toggleState(el) : null;
    const options = el.tagName === "SELECT"
      ? [...el.options].map((o) => clean(o.label, 80)).filter(Boolean).slice(0, 20)
      : [];
    const rawVal = secret ? "" : (el.tagName === "SELECT"
      ? clean(el.selectedOptions[0]?.label ?? "", 200)
      : clean(el.value ?? (el.isContentEditable ? textOf(el) : ""), 200));
    return {
      url: location.href,
      window: clean(document.title, 160),
      modal: isModalEl(el),
      role: canonicalRole(el),
      names: names.slice(0, 3),
      id: stableIdOf(el),
      web: true,
      secret,
      path: landmarkPath(el),
      near: neighborNames(el, controls),
      fieldType: el.tagName === "INPUT" ? (el.type || "text").toLowerCase() : el.tagName.toLowerCase(),
      hadValue: !secret && rawVal.length > 0,
      toggleState: ts === "checked" ? 1 : ts === "not checked" ? 0 : null,
      options,
    };
  };
  const inspect = () => {
    let el = null;
    try {
      el = (input.ref || input.text) ? target() : focused();
    } catch {
      el = focused();
    }
    if (!el) return JSON.stringify(null);
    return JSON.stringify(describeTarget(el));
  };
  const collectTexts = (selector, max = 8) => {
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll(selector)) {
      if (!visible(el)) continue;
      const t = clean(textOf(el), 160);
      if (!t || seen.has(fold(t))) continue;
      seen.add(fold(t));
      out.push(t);
      if (out.length >= max) break;
    }
    return out;
  };
  const notices = () => JSON.stringify({
    url: location.href,
    title: clean(document.title, 160),
    statusTexts: collectTexts('[role="status"],[aria-live="polite"],.toast,.notice,.alert-success,.notification', 8),
    alertTexts: collectTexts('[role="alert"],[aria-live="assertive"],.error,.alert-danger,[aria-invalid="true"]', 8),
    headings: collectTexts('h1,h2,h3,[role="heading"]', 6),
  });
  const replayView = () => {
    const { controls } = outline(false);
    const active = focused();
    const dialogs = [...document.querySelectorAll("dialog[open],[role='dialog'],[role='alertdialog'],[aria-modal='true']")].filter(visible);
    const activeDialog = dialogs.at(-1) ?? null;
    const windows = [{ title: clean(document.title, 160), modal: false }];
    if (activeDialog) {
      const dlgTitle = clean(
        activeDialog.getAttribute("aria-label")
        || textOf(activeDialog.querySelector("h1,h2,h3,[role='heading']") ?? {})
        || "",
        160,
      );
      windows.push({ title: dlgTitle, modal: true });
    }
    const items = [];
    let focusedIdx = null;
    for (const item of controls) {
      const el = item.el;
      const r = item.rect;
      const secret = isSecretField(el);
      const kind = kindOf(el);
      const role = canonicalRole(el);
      const name = nameOf(el);
      const names = name ? [name] : [];
      const ref = refOf(el);
      const inModal = activeDialog ? within(activeDialog, el) : false;
      const enabled = !el.disabled && el.getAttribute("aria-disabled") !== "true";
      let valueKind = "none";
      let valueState = 0;
      let valueText = "";
      let valueHash = 0;
      let valueLen = 0;
      if (isToggle(kind)) {
        const ts = toggleState(el);
        if (ts !== null) {
          valueKind = "state";
          valueState = ts === "checked" ? 1 : 0;
        }
      } else if (el.tagName === "SELECT") {
        valueKind = "text";
        valueText = clean(el.selectedOptions[0]?.label ?? "", 160);
      } else if (!secret && /^(INPUT|TEXTAREA)$/.test(el.tagName) || el.isContentEditable) {
        const raw = el.isContentEditable ? textOf(el) : String(el.value ?? "");
        valueKind = "field";
        valueHash = fieldHash(raw);
        valueLen = raw.length;
      }
      const idx = items.length;
      if (el === active) focusedIdx = idx;
      items.push({
        ref,
        role,
        names,
        id: stableIdOf(el),
        enabled,
        secret,
        window: inModal ? 1 : 0,
        x: Math.round(r.left),
        y: Math.round(r.top),
        w: Math.max(1, Math.round(r.right - r.left)),
        h: Math.max(1, Math.round(r.bottom - r.top)),
        path: landmarkPath(el),
        valueKind,
        valueState,
        valueText,
        valueHash,
        valueLen,
      });
    }
    // Include modal dialog static texts so `judge::words_of` describes unexpected dialogs accurately.
    if (activeDialog) {
      const text = clean(textOf(activeDialog), 240);
      if (text) {
        const r = box(activeDialog);
        items.push({
          ref: "",
          role: "AXStaticText",
          names: [text],
          id: "",
          enabled: true,
          secret: false,
          window: 1,
          x: Math.round(r.left),
          y: Math.round(r.top),
          w: Math.max(1, Math.round(r.right - r.left)),
          h: Math.max(1, Math.round(r.bottom - r.top)),
          path: [],
          valueKind: "none",
          valueState: 0,
          valueText: "",
          valueHash: 0,
          valueLen: 0,
        });
      }
    }
    return JSON.stringify({
      url: location.href,
      title: clean(document.title, 160),
      complete: items.length < 3900,
      windows,
      focused: focusedIdx,
      things: items,
    });
  };
  const replayControls = () => {
    const { controls } = outline(false);
    const out = [];
    for (const item of controls) {
      const el = item.el;
      if (isSecretField(el)) continue;
      const name = nameOf(el);
      if (!name) continue;
      out.push({
        role: canonicalRole(el),
        name,
        id: stableIdOf(el),
        disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
        near: neighborNames(el, controls),
      });
      if (out.length >= 120) break;
    }
    return JSON.stringify({ url: location.href, title: clean(document.title, 160), controls: out });
  };

  const actions = {
    state: () => `${document.readyState} ${mem.changes}`,
    where: () => `${location.href}\n${document.title}`,
    has: () => (fold(pageText()).includes(fold(input.text)) ? "yes" : "no"),
    inspect,
    notices,
    replay_view: replayView,
    replay_controls: replayControls,
    toggle_state: () => {
      const el = mem.byRef.get(String(input.ref ?? "").replace(/[[\]]/g, ""))?.deref();
      return el?.isConnected ? (toggleState(el) ?? "") : "";
    },
    toggle_click: () => {
      const el = mem.byRef.get(String(input.ref ?? "").replace(/[[\]]/g, ""))?.deref();
      if (!el?.isConnected || el.disabled || el.getAttribute("aria-disabled") === "true") return "";
      withoutFileWindow(() => el.click());
      return toggleState(el) ?? "";
    },
    // The address of this very page: the tab may already be on its way to another one.
    pressed: () => `${location.href}\n${pressed()}`,
    snapshot, find, read, click, type, press, select, scroll,
  };
  try {
    const out = actions[input.action]();
    return out && typeof out === "object" && out.pending ? `?${JSON.stringify(out.pending)}` : `+${out}`;
  } catch (e) {
    return `!${e instanceof Refusal ? e.message : `The page refused: ${e?.message ?? e}`}`;
  }
}
