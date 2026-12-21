import type { Block, Turn } from "@/lib/chatModel";
export interface FileEntry { path: string; status: string; size: number; modified: string }
export interface FileSnapshot {
  files: FileEntry[];
  truncated: boolean;
  gitError: boolean;
  changes: FileEntry[] | null;
  baseCommit: string | null;
}
export interface FileEdit { path: string; at: number }
export interface FileScope { tile?: string; base?: string | null; edits: FileEdit[] }
export interface PanelSettings { open: boolean; width: number; selected: string }
export const PANEL_KEY = "desk.file-panels.v1";
export const OPEN_FILE_EVENT = "desk-open-project-file";

export function filePath(root: string, value: string): string | null {
  let path = value.trim().replace(/:\d+(?::\d+)?$/, "").replace(/#L\d+(?:-L\d+)?$/, "");
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  path = path.replace(/\\/g, "/");
  if (path.startsWith(base + "/")) path = path.slice(base.length + 1);
  if (path.startsWith("./")) path = path.slice(2);
  if (!path || path.startsWith("/") || /[:\0]/.test(path)) return null;
  if (path.split("/").some(p => !p || p.startsWith(".") || /^(credentials(\.json)?|secrets(\.json)?|id_rsa|id_ed25519)$/i.test(p) || /\.(pem|key|p12|pfx)$/i.test(p))) return null;
  return path;
}
export function panelSettings(raw: unknown): PanelSettings {
  const x = raw && typeof raw === "object" ? raw as Partial<PanelSettings> : {};
  return { open: x.open === true, width: typeof x.width === "number" && Number.isFinite(x.width) ? Math.min(760, Math.max(280, x.width)) : 420, selected: typeof x.selected === "string" ? x.selected : "" };
}
export function loadSettings(storage: Pick<Storage, "getItem">, key: string): PanelSettings {
  try { return panelSettings(JSON.parse(storage.getItem(PANEL_KEY) ?? "{}")[key]); } catch { return panelSettings(null); }
}
export function saveSettings(storage: Pick<Storage, "getItem" | "setItem">, key: string, settings: PanelSettings) {
  try {
    const raw = JSON.parse(storage.getItem(PANEL_KEY) ?? "{}");
    const map = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    map[key] = panelSettings(settings);
    // Keep metadata only, never file contents, and bound abandoned session state.
    storage.setItem(PANEL_KEY, JSON.stringify(Object.fromEntries(Object.entries(map).slice(-200))));
  } catch { /* Storage can be disabled. The current panel still works. */ }
}
export interface TreeRow extends Partial<FileEntry> { path: string; name: string; directory: boolean; depth: number; status: string }
export function visibleTree(files: FileEntry[], query: string, expanded: Set<string>): TreeRow[] {
  const matches = files.filter(f => f.path.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const nodes = new Map<string, TreeRow>();
  for (const f of matches) {
    const parts = f.path.split("/");
    for (let i=0; i<parts.length; i++) {
      const path = parts.slice(0,i+1).join("/");
      if (!query && parts.slice(0,i).some((_,n) => !expanded.has(parts.slice(0,n+1).join("/")))) break;
      nodes.set(path, i === parts.length-1 ? { ...f, name: parts[i], directory:false, depth:i } : { path, name:parts[i], directory:true, depth:i, status:"" });
    }
  }
  const groups = new Map<string,TreeRow[]>();
  for (const n of nodes.values()) {
    const p = n.path.split("/").slice(0,-1).join("/");
    const list = groups.get(p) ?? [];
    list.push(n); groups.set(p,list);
  }
  const children = (parent: string): TreeRow[] => (groups.get(parent) ?? []).sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name)).flatMap(n => [n, ...(n.directory ? children(n.path) : [])]);
  return children("");
}
export function fileEdits(root: string, turns: Turn[]): { paths: string[]; edits: FileEdit[] } {
  const paths = new Map<string, number>();
  const walk = (blocks: Block[]) => { for (const b of blocks) {
    if (b.kind === "subagent") walk(b.children);
    if (b.kind !== "tool" || b.status !== "ok" || !/^(Edit|Write|MultiEdit|NotebookEdit|apply_patch|file_change|write_file|edit_file)$/i.test(b.name)) continue;
    const add = (p: unknown, at = 0) => {
      const path = typeof p === "string" && filePath(root, p);
      if (path) paths.set(path, Math.max(at, paths.get(path) ?? 0));
    };
    if (b.filePaths?.length) {
      for (const path of b.filePaths) add(path, b.recordedAt);
      continue;
    }
    let input: unknown;
    try { input = JSON.parse(b.input); } catch { /* apply_patch may be plain text */ }
    if (b.name === "file_change") {
      // The completed event carries the final list, even when the call began with no paths.
      try { input = JSON.parse(b.output || b.input); } catch { /* use the call when it has a full list */ }
    }
    const info = input && typeof input === "object" ? input as Record<string, unknown> : {};
    for (const key of ["file_path", "path", "notebook_path", "file"]) add(info[key]);
    const changes = Array.isArray(input) ? input : info.changes;
    if (Array.isArray(changes)) for (const change of changes) if (change && typeof change === "object") add(change.path);
    if (b.name.toLowerCase() === "apply_patch") {
      const patch = typeof info.patch === "string" ? info.patch : typeof info.input === "string" ? info.input : b.input;
      for (const match of patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) add(match[1]);
    }
  } };
  for (const turn of turns) if (turn.role === "agent") walk(turn.blocks);
  const ordered = [...paths.keys()].sort();
  return { paths: ordered, edits: ordered.flatMap(path => {
    const at = paths.get(path);
    return at ? [{ path, at }] : [];
  }) };
}
export interface Token { text: string; kind: "plain" | "comment" | "string" | "keyword" | "number" }
export function highlight(text: string): Token[] {
  const re = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60)|\b(const|let|var|fn|pub|return|if|else|function|import|from|export|class|type|interface|async|await|true|false|null|def|use|struct|match|impl|for|while)\b|\b(\d+(?:\.\d+)?)\b/g;
  const out: Token[]=[]; let cursor=0;
  for (const m of text.matchAll(re)) { if (m.index!>cursor) out.push({ text:text.slice(cursor,m.index),kind:"plain" }); out.push({text:m[0],kind:m[1]?"comment":m[2]?"string":m[3]?"keyword":"number"}); cursor=m.index!+m[0].length; }
  if(cursor<text.length) out.push({text:text.slice(cursor),kind:"plain"});
  return out;
}
