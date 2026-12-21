// Pure data helpers for the Pliki screen (zero React/Tauri dependencies).

export const HOME_URL = "localhost:5173";
export const ORDERS_URL = "localhost:5173/zamowienia";

export type FileKind = "markdown" | "code" | "csv" | "tsv" | "image" | "pdf" | "html" | "text";

export interface TreeNode {
  path: string;
  name: string;
  folder: boolean;
  /** True for folders returned with a trailing slash by project_files (loaded lazily via project_dir). */
  lazy: boolean;
  parents: string[];
}

export interface TokenPart {
  text: string;
  kind: "" | "c" | "s" | "k" | "f";
}

export interface CsvCell {
  text: string;
  cls: string;
  isBadge: boolean;
  badgeCls: string;
}

export interface MdPiece {
  text: string;
  plain: boolean;
  link: boolean;
  mono: boolean;
  to: string;
}

export interface MdTableRow {
  cells: { text: string; cls: string }[];
}

export interface MdBlock {
  hero?: boolean;
  heading?: boolean;
  paragraph?: boolean;
  check?: boolean;
  table?: boolean;
  diagram?: boolean;
  codeBlock?: boolean;
  text?: string;
  progress?: boolean;
  count?: string;
  percent?: string;
  pieces?: MdPiece[];
  done?: boolean;
  lineIndex?: number;
  headers?: string[];
  rows?: MdTableRow[];
  from?: string;
  queue?: string;
  to?: string;
  codeText?: string;
}

export interface SearchHit {
  path: string;
  line: number;
  location: string;
  snippet: string;
}

export interface FileBuffer {
  source: string;
  saved: string;
  past: string[];
  future: string[];
}

const ICONS: Record<string, [string, string]> = {
  ts: ["accent", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  tsx: ["accent", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  js: ["amber", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  jsx: ["amber", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  mjs: ["amber", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  cjs: ["amber", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  rs: ["claude", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  py: ["accent-2", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  go: ["accent", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  css: ["accent-2", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  html: ["amber", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  htm: ["amber", "m8 6-6 6 6 6m8-12 6 6-6 6M14 4l-4 16"],
  md: ["accent-2", "M2 5h20v14H2zM5 15V9l3 4 3-4v6M17 9v6m-2-2 2 2 2-2"],
  markdown: ["accent-2", "M2 5h20v14H2zM5 15V9l3 4 3-4v6M17 9v6m-2-2 2 2 2-2"],
  mdx: ["accent-2", "M2 5h20v14H2zM5 15V9l3 4 3-4v6M17 9v6m-2-2 2 2 2-2"],
  mmd: ["accent-2", "M2 5h20v14H2zM5 15V9l3 4 3-4v6M17 9v6m-2-2 2 2 2-2"],
  csv: ["emerald", "M3 4h18v16H3zM3 10h18M3 15h18M10 10v10"],
  tsv: ["emerald", "M3 4h18v16H3zM3 10h18M3 15h18M10 10v10"],
  json: ["fg-muted", "M9 3H7v6l-3 3 3 3v6h2M15 3h2v6l3 3-3 3v6h-2"],
  jsonc: ["fg-muted", "M9 3H7v6l-3 3 3 3v6h2M15 3h2v6l3 3-3 3v6h-2"],
  yaml: ["fg-muted", "M9 3H7v6l-3 3 3 3v6h2M15 3h2v6l3 3-3 3v6h-2"],
  yml: ["fg-muted", "M9 3H7v6l-3 3 3 3v6h2M15 3h2v6l3 3-3 3v6h-2"],
  toml: ["fg-muted", "M9 3H7v6l-3 3 3 3v6h2M15 3h2v6l3 3-3 3v6h-2"],
  pdf: ["rose", "M14 2H5v20h14V7zM14 2v5h5M8 13h8M8 17h5"],
  png: ["accent-2", "M3 3h18v18H3zM3 17l5-5 3 3 4-5 6 6M8 8h.1"],
  jpg: ["accent-2", "M3 3h18v18H3zM3 17l5-5 3 3 4-5 6 6M8 8h.1"],
  jpeg: ["accent-2", "M3 3h18v18H3zM3 17l5-5 3 3 4-5 6 6M8 8h.1"],
  gif: ["accent-2", "M3 3h18v18H3zM3 17l5-5 3 3 4-5 6 6M8 8h.1"],
  webp: ["accent-2", "M3 3h18v18H3zM3 17l5-5 3 3 4-5 6 6M8 8h.1"],
  svg: ["accent-2", "M3 3h18v18H3zM3 17l5-5 3 3 4-5 6 6M8 8h.1"],
  web: ["emerald", "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18"],
};

const DEFAULT_ICON: [string, string] = ["fg-muted", "M14 2H5v20h14V7zM14 2v5h5"];

export function fileName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function fileExt(path: string): string {
  const name = fileName(path);
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toLowerCase();
}

export function iconForExt(ext: string): { color: string; icon: string } {
  const [token, icon] = ICONS[ext.toLowerCase()] ?? DEFAULT_ICON;
  const color = token === "claude" ? "var(--agent-claude)" : `var(--${token})`;
  return { color, icon };
}

export function classifyFile(path: string): FileKind {
  const ext = fileExt(path);
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  if (ext === "csv") return "csv";
  if (ext === "tsv") return "tsv";
  if (ext === "pdf") return "pdf";
  if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif" || ext === "webp" || ext === "svg") return "image";
  if (ext === "html" || ext === "htm") return "html";
  if (
    ext === "ts" || ext === "tsx" || ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs" ||
    ext === "json" || ext === "jsonc" || ext === "rs" || ext === "py" || ext === "go" || ext === "css" ||
    ext === "toml" || ext === "yaml" || ext === "yml" || ext === "sh" || ext === "sql" || ext === "xml"
  ) {
    return "code";
  }
  return "text";
}

export function isEditableKind(kind: FileKind): boolean {
  return kind === "markdown" || kind === "code" || kind === "csv" || kind === "tsv" || kind === "text" || kind === "html";
}

export function isNativePreviewKind(kind: FileKind): boolean {
  return kind === "image" || kind === "pdf" || kind === "html";
}

export function joinProjectPath(projectPath: string, relPath: string): string {
  const sep = projectPath.includes("\\") && !projectPath.includes("/") ? "\\" : "/";
  const base = projectPath.replace(/[\\/]+$/, "");
  const rel = relPath.replace(/^[\\/]+/, "").replace(/[\\/]+$/, "");
  if (!rel) return base;
  return `${base}${sep}${sep === "\\" ? rel.replace(/\//g, "\\") : rel}`;
}

export function buildTreeNodes(paths: string[]): TreeNode[] {
  const seenFolders = new Map<string, TreeNode>();
  const files: TreeNode[] = [];
  const seenFiles = new Set<string>();

  for (const raw of paths) {
    const normalized = raw.replace(/\\/g, "/");
    if (!normalized) continue;
    const isLazyDir = normalized.endsWith("/");
    const clean = normalized.replace(/\/+$/, "");
    if (!clean) continue;

    const parts = clean.split("/").filter(Boolean);
    const parents: string[] = [];

    for (let i = 0; i < (isLazyDir ? parts.length : parts.length - 1); i++) {
      const folderPath = parts.slice(0, i + 1).join("/");
      const isTargetLazy = isLazyDir && i === parts.length - 1;
      const existing = seenFolders.get(folderPath);
      if (!existing) {
        seenFolders.set(folderPath, {
          path: folderPath,
          name: parts[i],
          folder: true,
          lazy: isTargetLazy,
          parents: [...parents],
        });
      } else if (!isTargetLazy) {
        existing.lazy = false;
      }
      parents.push(folderPath);
    }

    if (!isLazyDir && !seenFiles.has(clean)) {
      seenFiles.add(clean);
      files.push({
        path: clean,
        name: parts[parts.length - 1],
        folder: false,
        lazy: false,
        parents,
      });
    }
  }

  // Build hierarchical order: folders first (alphabetical), then files (alphabetical).
  const byParent = new Map<string, TreeNode[]>();
  const addChild = (parent: string, node: TreeNode) => {
    let list = byParent.get(parent);
    if (!list) {
      list = [];
      byParent.set(parent, list);
    }
    list.push(node);
  };

  for (const node of seenFolders.values()) {
    addChild(node.parents[node.parents.length - 1] ?? "", node);
  }
  for (const node of files) {
    addChild(node.parents[node.parents.length - 1] ?? "", node);
  }

  for (const list of byParent.values()) {
    list.sort((a, b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
  }

  const ordered: TreeNode[] = [];
  const visit = (parent: string) => {
    const children = byParent.get(parent);
    if (!children) return;
    for (const child of children) {
      ordered.push(child);
      if (child.folder) visit(child.path);
    }
  };
  visit("");
  return ordered;
}

export function mergeDirEntries(existing: string[], folderPath: string, children: string[]): string[] {
  const folderKey = `${folderPath.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  const next = existing.filter((p) => p.replace(/\\/g, "/") !== folderKey);
  const seen = new Set(next.map((p) => p.replace(/\\/g, "/")));
  for (const child of children) {
    const norm = child.replace(/\\/g, "/");
    if (!seen.has(norm)) {
      seen.add(norm);
      next.push(norm);
    }
  }
  return next;
}

export function filterTreeNodes(
  nodes: TreeNode[],
  expanded: Record<string, boolean>,
  query: string,
): TreeNode[] {
  const term = query.trim().toLowerCase();
  if (term.startsWith("?")) return [];
  if (!term) {
    return nodes.filter((n) => n.parents.every((parent) => !!expanded[parent]));
  }
  const matchedFolders = new Set<string>();
  const matched = new Set<string>();
  for (const n of nodes) {
    if (n.path.toLowerCase().includes(term)) {
      matched.add(n.path);
      for (const p of n.parents) matchedFolders.add(p);
    }
  }
  return nodes.filter((n) => matched.has(n.path) || matchedFolders.has(n.path));
}

const TOKEN_RE = /(\/\/.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:async|await|function|const|let|var|type|interface|enum|return|if|else|for|while|throw|new|true|false|string|number|boolean|void|class|null|undefined|export|import|from|fn|pub|struct|impl|match|use|mod|def)\b|\b\d+\b|[a-zA-Z_$][\w$]*(?=\s*\())/g;
const KEYWORD_RE = /^(async|await|function|const|let|var|type|interface|enum|return|if|else|for|while|throw|new|true|false|string|number|boolean|void|class|null|undefined|export|import|from|fn|pub|struct|impl|match|use|mod|def)$/;

export function tokenizeLine(line: string): TokenPart[] {
  if (!line) return [{ text: " ", kind: "" }];
  return line
    .split(TOKEN_RE)
    .filter((x) => x !== "")
    .map((text): TokenPart => ({
      text,
      kind: text.startsWith("//")
        ? "c"
        : /^["']|^\d+$/.test(text)
          ? "s"
          : KEYWORD_RE.test(text)
            ? "k"
            : /^[\w$]+$/.test(text)
              ? "f"
              : "",
    }));
}

function splitDelimitedLine(line: string, sep: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === sep && !quoted) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function parseDelimitedRows(source: string, sep = ","): CsvCell[][] {
  return source
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((line, rowIdx) => {
      const cols = splitDelimitedLine(line, sep);
      return cols.map((text, colIdx) => {
        const lower = text.toLowerCase();
        const isEmerald = rowIdx > 0 && (lower === "wysłane" || lower === "ok" || lower === "done" || lower === "sent");
        const isAccent = rowIdx > 0 && (lower === "przyjęte" || lower === "accepted" || lower === "open");
        const isBadge = rowIdx > 0 && colIdx === cols.length - 1 && (isEmerald || isAccent);
        return {
          text,
          cls: colIdx === 0 ? "mono" : "",
          isBadge,
          badgeCls: isEmerald ? "badge badge--emerald" : isAccent ? "badge badge--accent" : "badge",
        };
      });
    });
}

export function resolveMarkdownLink(
  currentPath: string,
  target: string,
  availableFiles: Set<string>,
): string | null {
  const cleanTarget = target.split("#")[0]?.trim() ?? "";
  if (!cleanTarget || /^https?:\/\//i.test(cleanTarget)) return null;
  if (availableFiles.has(cleanTarget)) return cleanTarget;
  const dir = currentPath.replace(/\\/g, "/").split("/").slice(0, -1);
  for (const part of cleanTarget.split("/")) {
    if (part === "..") dir.pop();
    else if (part && part !== ".") dir.push(part);
  }
  const resolved = dir.join("/");
  return availableFiles.has(resolved) ? resolved : null;
}

function mdPieces(text: string, currentPath: string, availableFiles: Set<string>): MdPiece[] {
  return text
    .split(/(\[[^\]]+\]\([^)]+\)|`[^`]+`)/g)
    .filter(Boolean)
    .map((piece) => {
      const md = piece.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      const mono = piece.startsWith("`") && piece.endsWith("`");
      const label = md ? md[1] : mono ? piece.slice(1, -1) : piece;
      const target = md ? md[2] : mono ? label : "";
      const resolved = target ? resolveMarkdownLink(currentPath, target, availableFiles) : null;
      const link = resolved !== null;
      return {
        text: label,
        plain: !link && !mono,
        link,
        mono: !link && mono,
        to: resolved ?? "",
      };
    });
}

export function parseMarkdownBlocks(
  source: string,
  currentPath: string,
  availableFiles: Set<string>,
): MdBlock[] {
  const lines = source.split(/\r?\n/);
  const blocks: MdBlock[] = [];
  const cells = (line: string) =>
    line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((x) => x.trim());

  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].trim();
    if (!row) continue;

    if (row.startsWith("# ")) {
      blocks.push({ hero: true, text: row.slice(2).trim() });
    } else if (row.startsWith("## ")) {
      const tasks: string[] = [];
      for (let j = i + 1; j < lines.length && !lines[j].trim().startsWith("#"); j++) {
        if (/^- \[[ xX]\]/.test(lines[j].trim())) tasks.push(lines[j].trim());
      }
      const done = tasks.filter((x) => x[3]?.toLowerCase() === "x").length;
      blocks.push({
        heading: true,
        text: row.slice(3).trim(),
        progress: tasks.length > 0,
        count: `${done} / ${tasks.length}`,
        percent: `${Math.round((100 * done) / (tasks.length || 1))}%`,
      });
    } else if (row.startsWith("```")) {
      const isMermaid = row.slice(3).trim().toLowerCase() === "mermaid";
      const body: string[] = [];
      while (i + 1 < lines.length && !lines[++i].trim().startsWith("```")) {
        body.push(lines[i]);
      }
      if (isMermaid) {
        const edgeLine = body.find((l) => l.includes("-->")) ?? "";
        const [from, queue, to] = edgeLine.split("-->").map((s) => s.trim());
        if (from && queue && to) {
          blocks.push({ diagram: true, from, queue, to });
        } else {
          blocks.push({ codeBlock: true, codeText: body.join("\n") });
        }
      } else {
        blocks.push({ codeBlock: true, codeText: body.join("\n") });
      }
    } else if (/^- \[[ xX]\]/.test(row)) {
      blocks.push({
        check: true,
        done: row[3]?.toLowerCase() === "x",
        text: row.slice(5).trim().replace(/`/g, ""),
        lineIndex: i,
      });
    } else if (row.startsWith("|") && row.endsWith("|")) {
      const headers = cells(row);
      const rows: MdTableRow[] = [];
      while (i + 1 < lines.length && lines[i + 1].trim().startsWith("|")) {
        const next = lines[++i].trim();
        if (/^[|\s:-]+$/.test(next)) continue;
        rows.push({
          cells: cells(next).map((text, idx) => ({ text, cls: idx === 0 ? "mono" : "" })),
        });
      }
      blocks.push({ table: true, headers, rows });
    } else {
      blocks.push({ paragraph: true, pieces: mdPieces(lines[i], currentPath, availableFiles) });
    }
  }
  return blocks;
}

function isValidIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

/**
 * Only an explicit http(s) scheme, localhost, [::1], or an IP address (with optional
 * port) counts as a web preview URL. Bare names like `app.vue`, `Main.java`, or
 * `docs/readme` return null so they resolve as project paths instead of leaking over HTTP.
 */
export function normalizePreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : null;
    } catch {
      return null;
    }
  }
  const authEnd = trimmed.search(/[/?#]/);
  const authority = authEnd >= 0 ? trimmed.slice(0, authEnd) : trimmed;
  if (!authority) return null;

  const isBracketedIpv6 = /^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/.test(authority);
  const hostPort = /^([^:]+)(?::(\d{1,5}))?$/.exec(authority);
  const host = hostPort?.[1] ?? "";
  const isLocalhost = host.toLowerCase() === "localhost";
  const isIpv4 = isValidIpv4(host);

  if (!isBracketedIpv6 && !isLocalhost && !isIpv4) {
    return null;
  }
  const candidate = `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "http:" ? candidate : null;
  } catch {
    return null;
  }
}

export function isLocalDemoUrl(raw: string): boolean {
  const clean = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return clean === HOME_URL || clean === ORDERS_URL;
}

export function pushRecentFile(list: string[], path: string, limit = 8): string[] {
  if (!path) return list;
  return [path, ...list.filter((p) => p !== path)].slice(0, limit);
}

export function findFirstMatchLine(source: string, term: string): number {
  const needle = term.trim().toLowerCase();
  if (!needle) return 0;
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(needle)) return i + 1;
  }
  return 0;
}

export function buildLocalHits(
  path: string,
  source: string,
  term: string,
  maxPerFile = 5,
): SearchHit[] {
  const needle = term.trim().toLowerCase();
  if (!needle) return [];
  const hits: SearchHit[] = [];
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length && hits.length < maxPerFile; i++) {
    const line = lines[i];
    const at = line.toLowerCase().indexOf(needle);
    if (at < 0) continue;
    const start = at > 22 ? Math.max(at - 9, 0) : 0;
    hits.push({
      path,
      line: i + 1,
      location: `${path}:${i + 1}`,
      snippet: (start ? "…" : "") + line.slice(start).trim(),
    });
  }
  return hits;
}

export function putBufferSource(buf: FileBuffer, next: string): FileBuffer {
  if (next === buf.source) return buf;
  return {
    ...buf,
    past: [...buf.past, buf.source].slice(-150),
    source: next,
    future: [],
  };
}

export function stepBufferHistory(buf: FileBuffer, back: boolean): FileBuffer {
  if (back) {
    if (buf.past.length === 0) return buf;
    return {
      ...buf,
      source: buf.past[buf.past.length - 1],
      past: buf.past.slice(0, -1),
      future: [...buf.future, buf.source],
    };
  }
  if (buf.future.length === 0) return buf;
  return {
    ...buf,
    source: buf.future[buf.future.length - 1],
    past: [...buf.past, buf.source],
    future: buf.future.slice(0, -1),
  };
}
