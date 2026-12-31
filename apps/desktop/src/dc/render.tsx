import { BranchThread, ThreadRow } from "@desk2/ui";
import { createElement, Fragment, isValidElement, type CSSProperties, type ReactNode } from "react";
import { AgentAvatar, type AgentAvatarProps, type AgentAvatarSize } from "@/components/AgentAvatar";
import { VoiceAvatar } from "@/components/VoiceAvatar";
import { decodeEntities, type DcNode } from "./parse";

export type Vals = Record<string, unknown>;
export type Tr = (text: string) => string;
type Scope = { as: string; v: unknown }[];

const BLOCK_PARENTS = new Set(["table", "thead", "tbody", "tfoot", "tr", "colgroup", "select", "ul", "ol", "svg", "g", "defs"]);
export const TRANSLATED_ATTRS = new Set(["title", "aria-label", "placeholder", "alt", "aria-description"]);

function lookup(vals: Vals, scope: Scope, path: string): unknown {
  if (path.startsWith("!")) return !lookup(vals, scope, path.slice(1));
  if (path === "true") return true;
  if (path === "false") return false;
  const parts = path.split(".");
  let root: unknown = vals;
  let rest = parts;
  for (let i = scope.length - 1; i >= 0; i--) {
    if (scope[i].as === parts[0]) {
      root = scope[i].v;
      rest = parts.slice(1);
      break;
    }
  }
  for (const k of rest) root = root == null ? undefined : (root as Record<string, unknown>)[k];
  return root;
}

const HOLE = /\{\{\s*([\w.$]+)\s*\}\}/g;
const WHOLE = /^\s*\{\{\s*(!?[\w.$]+)\s*\}\}\s*$/;

function interpolate(s: string, vals: Vals, scope: Scope): string {
  return s.replace(HOLE, (_, p: string) => {
    const v = lookup(vals, scope, p);
    return v == null || typeof v === "function" || typeof v === "object" ? "" : String(v);
  });
}

const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

function attrName(name: string, inSvg: boolean): string {
  if (name === "class") return "className";
  if (name === "for") return "htmlFor";
  if (name === "xlink:href") return "xlinkHref";
  const l = name.toLowerCase();
  if (l === "colspan") return "colSpan";
  if (l === "rowspan") return "rowSpan";
  if (l === "readonly") return "readOnly";
  if (l === "maxlength") return "maxLength";
  if (l === "autocorrect") return "autoCorrect";
  if (l === "autocapitalize") return "autoCapitalize";
  if (l === "autocomplete") return "autoComplete";
  if (l === "spellcheck") return "spellCheck";
  if (name.startsWith("aria-") || name.startsWith("data-")) return name;
  if (inSvg && name.includes("-")) return camel(name);
  if (name.includes("-")) return camel(name);
  return name;
}

export function parseStyle(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  let depth = 0;
  let cur = "";
  const parts: string[] = [];
  for (const c of css) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === ";" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);
  for (const p of parts) {
    const k = p.indexOf(":");
    if (k < 0) continue;
    const prop = p.slice(0, k).trim();
    const val = p.slice(k + 1).trim();
    if (!prop || !val) continue;
    out[prop.startsWith("--") ? prop : camel(prop)] = val;
  }
  return out;
}

const FORM_VALUE_TAGS = new Set(["input", "textarea", "select"]);

function toOptionalBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const s = v.trim().toLowerCase();
    if (s === "true") return true;
    if (s === "false") return false;
  }
  return undefined;
}

function toAvatarSize(v: unknown): AgentAvatarSize | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (s === "xs" || s === "sm" || s === "md" || s === "lg" || s === "xl") return s;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function renderDeskAvatar(n: Extract<DcNode, { t: "el" }>, key: number, vals: Vals, scope: Scope, tr: Tr): ReactNode {
  const raw: Record<string, unknown> = {};
  for (const [name, attr] of Object.entries(n.attrs)) {
    const whole = WHOLE.exec(attr);
    if (whole) raw[name] = lookup(vals, scope, whole[1]);
    else {
      const decoded = decodeEntities(attr);
      raw[name] = attr.includes("{{")
        ? interpolate(TRANSLATED_ATTRS.has(name) ? tr(decoded) : decoded, vals, scope)
        : TRANSLATED_ATTRS.has(name) ? tr(decoded) : decoded;
    }
  }
  const style = typeof raw.style === "string"
    ? (parseStyle(raw.style) as CSSProperties)
    : typeof raw.style === "object" && raw.style !== null
      ? (raw.style as CSSProperties)
      : undefined;
  const audioRaw = raw["audio-level"] ?? raw.audioLevel;
  const audioLevel = typeof audioRaw === "number"
    ? audioRaw
    : typeof audioRaw === "string" && audioRaw.trim() !== "" && Number.isFinite(Number(audioRaw))
      ? Number(audioRaw)
      : undefined;
  const idVal = raw.id ?? raw.agent ?? raw.av;
  const errorVal = typeof raw.error === "boolean" || typeof raw.error === "string" ? raw.error : undefined;
  const props: AgentAvatarProps = {
    id: typeof idVal === "string" ? idVal : "",
    size: toAvatarSize(raw.size),
    state: typeof raw.state === "string" ? raw.state : undefined,
    status: typeof raw.status === "string" ? raw.status : undefined,
    busy: toOptionalBool(raw.busy),
    working: toOptionalBool(raw.working),
    live: toOptionalBool(raw.live),
    error: errorVal,
    waitingForApproval: toOptionalBool(raw.waiting ?? raw.waitingForApproval),
    speaking: toOptionalBool(raw.speaking),
    audioLevel,
    round: toOptionalBool(raw.round),
    label: typeof raw["aria-label"] === "string" ? raw["aria-label"] : typeof raw.label === "string" ? raw.label : undefined,
    className: typeof raw.class === "string" ? raw.class : typeof raw.className === "string" ? raw.className : undefined,
    style,
  };
  const source = raw["output-source"];
  return source === "tts" || source === "live"
    ? createElement(VoiceAvatar, { ...props, key, source })
    : createElement(AgentAvatar, { ...props, key });
}

/** Rows of the `keep` lists: React leaves alone what it gets as the same element again. */
const keptRows = new WeakMap<unknown[], { node: DcNode; tr: Tr; rows: ReactNode[] }>();

function renderNodes(nodes: DcNode[], vals: Vals, scope: Scope, tr: Tr, parentTag: string, inSvg: boolean): ReactNode[] {
  const out: ReactNode[] = [];
  nodes.forEach((n, idx) => {
    if (n.t === "text") {
      const WS = /^[ \t\r\n]*$/;
      const dec = decodeEntities(n.s);
      if (WS.test(dec)) {
        if (BLOCK_PARENTS.has(parentTag) || idx === 0 || idx === nodes.length - 1) return;
        out.push(" ");
        return;
      }
      const lead = /^[ \t\r\n]+/.test(dec) ? " " : "";
      const trail = /[ \t\r\n]+$/.test(dec) ? " " : "";
      const core = dec.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "").replace(/[ \t\r\n]+/g, " ");
      const s = lead + interpolate(tr(core), vals, scope) + trail;
      out.push(s);
    } else if (n.t === "if") {
      if (lookup(vals, scope, n.path)) out.push(createElement(Fragment, { key: idx }, ...renderNodes(n.kids, vals, scope, tr, parentTag, inSvg)));
    } else if (n.t === "for") {
      const list = (lookup(vals, scope, n.path) as unknown[] | undefined) ?? [];
      const kept = n.keep ? keptRows.get(list) : undefined;
      if (kept?.node === n && kept.tr === tr) {
        out.push(...kept.rows);
        return;
      }
      const rows = list.map((item, k) => (
        createElement(Fragment, { key: `${idx}.${n.by ? String((item as Record<string, unknown>)[n.by]) : k}` }, ...renderNodes(n.kids, vals, [...scope, { as: n.as, v: item }], tr, parentTag, inSvg))
      ));
      if (n.keep) keptRows.set(list, { node: n, tr, rows });
      out.push(...rows);
    } else {
      out.push(renderElement(n, idx, vals, scope, tr, inSvg));
    }
  });
  return out;
}

function renderElement(n: Extract<DcNode, { t: "el" }>, key: number, vals: Vals, scope: Scope, tr: Tr, inSvg: boolean): ReactNode {
  const tag = n.tag;
  if (tag === "sc-slot") {
    const path = WHOLE.exec(n.attrs.value ?? "")?.[1];
    const value = path ? lookup(vals, scope, path) : null;
    return isValidElement(value) ? createElement(Fragment, {key}, value) : null;
  }
  if (tag === "desk-avatar") return renderDeskAvatar(n, key, vals, scope, tr);
  const svg = inSvg || tag === "svg";
  const props: Record<string, unknown> = { key };
  for (const [name, raw] of Object.entries(n.attrs)) {
    const pn = attrName(name, svg);
    const whole = WHOLE.exec(raw);
    let value: unknown;
    if (whole) value = lookup(vals, scope, whole[1]);
    else {
      const decoded = decodeEntities(raw);
      value = raw.includes("{{")
        ? interpolate(TRANSLATED_ATTRS.has(name) ? tr(decoded) : decoded, vals, scope)
        : TRANSLATED_ATTRS.has(name) ? tr(decoded) : decoded;
    }
    if (pn === "style" && typeof value === "string") {
      props.style = parseStyle(value);
      continue;
    }
    if (/^on[A-Z]/.test(pn)) {
      if (typeof value === "function") props[pn] = value;
      continue;
    }
    if (pn === "ref") {
      if (typeof value === "function") props.ref = value;
      continue;
    }
    if (value == null) continue;
    if (value === false && !pn.startsWith("aria-") && !pn.startsWith("data-")) {
      if (pn === "disabled" || pn === "checked" || pn === "autoFocus" || pn === "spellCheck" || pn === "autoComplete") {
        props[pn] = pn === "spellCheck" ? false : pn === "autoComplete" ? "off" : false;
      }
      continue;
    }
    if (pn === "spellCheck" && value === "false") {
      props.spellCheck = false;
      continue;
    }
    if (typeof value === "function" || (typeof value === "object" && pn !== "style")) continue;
    props[pn] = value;
  }
  if (FORM_VALUE_TAGS.has(tag) && "value" in n.attrs && props.value == null) props.value = "";
  if (tag === "input" && "checked" in n.attrs && props.checked == null) props.checked = false;
  const kids = renderNodes(n.kids, vals, scope, tr, tag, svg);
  if (tag === "input" || tag === "br" || tag === "img" || tag === "hr" || tag === "col") return createElement(tag, props);
  if (tag === "desk-thread") return createElement(BranchThread, props, ...kids);
  if (tag === "desk-row") return createElement(ThreadRow, props, ...kids);
  return createElement(tag, props, ...kids);
}

export function renderTemplate(nodes: DcNode[], vals: Vals, tr: Tr = (s) => s): ReactNode {
  return createElement(Fragment, null, ...renderNodes(nodes, vals, [], tr, "#root", false));
}
