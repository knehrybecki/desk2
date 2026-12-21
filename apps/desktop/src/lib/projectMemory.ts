import type { Turn } from "./chatModel";

export interface ProjectMemoryItem {
  id: string;
  text: string;
  createdAt: number;
  source: "auto" | "manual";
}

export interface ProjectMemoryState {
  enabled: boolean;
  items: ProjectMemoryItem[];
}

const STORAGE_KEY = "desk.projectMemory.v1";
const MAX_ITEMS = 40;
const listeners = new Set<() => void>();

type StoreShape = Record<string, ProjectMemoryState>;

function normKey(projectPath: string): string {
  return projectPath.trim().replace(/[\\/]+$/, "");
}

function readStore(): StoreShape {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as StoreShape) : {};
  } catch {
    return {};
  }
}

function writeStore(store: StoreShape): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    }
  } catch {
    /* quota full or private mode */
  }
  listeners.forEach((fn) => fn());
}

export function subscribeProjectMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getProjectMemory(projectPath: string | null | undefined): ProjectMemoryState {
  if (!projectPath) return { enabled: true, items: [] };
  const key = normKey(projectPath);
  const entry = readStore()[key];
  if (!entry) return { enabled: true, items: [] };
  return {
    enabled: entry.enabled !== false,
    items: Array.isArray(entry.items) ? entry.items : [],
  };
}

export function setProjectMemoryEnabled(projectPath: string, enabled: boolean): void {
  const key = normKey(projectPath);
  if (!key) return;
  const store = readStore();
  const cur = store[key] ?? { enabled: true, items: [] };
  store[key] = { ...cur, enabled };
  writeStore(store);
}

export function addProjectMemoryItem(
  projectPath: string,
  text: string,
  source: "auto" | "manual" = "manual",
): ProjectMemoryItem | null {
  const key = normKey(projectPath);
  const clean = text.trim().replace(/\s+/g, " ").slice(0, 400);
  if (!key || !clean) return null;
  const store = readStore();
  const cur = store[key] ?? { enabled: true, items: [] };
  if (cur.items.some((i) => i.text.toLowerCase() === clean.toLowerCase())) return null;
  const item: ProjectMemoryItem = {
    id: `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    text: clean,
    createdAt: Date.now(),
    source,
  };
  store[key] = {
    enabled: cur.enabled !== false,
    items: [item, ...cur.items].slice(0, MAX_ITEMS),
  };
  writeStore(store);
  return item;
}

export function removeProjectMemoryItem(projectPath: string, id: string): void {
  const key = normKey(projectPath);
  if (!key) return;
  const store = readStore();
  const cur = store[key];
  if (!cur) return;
  store[key] = { ...cur, items: cur.items.filter((i) => i.id !== id) };
  writeStore(store);
}

export function clearProjectMemory(projectPath: string): void {
  const key = normKey(projectPath);
  if (!key) return;
  const store = readStore();
  const cur = store[key];
  if (!cur) return;
  store[key] = { ...cur, items: [] };
  writeStore(store);
}

/** Detects explicit "zapamiętaj: ..." / "remember: ..." user instructions. */
export function parseExplicitMemoryNote(message: string): string | null {
  const m = message.trim().match(/^(?:zapami[ęe]taj|remember(?:\s+that)?)\s*[:,\-–]?\s+(.+)$/i);
  if (!m) return null;
  const note = m[1].trim();
  return note.length >= 4 ? note.slice(0, 400) : null;
}

/** Extracts concise project facts/decisions from the latest turns of a session. */
export function extractMemoryFromTurns(turns: readonly Turn[]): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.replace(/[#`*]+/g, "").replace(/\s+/g, " ").trim();
    if (clean.length < 16 || clean.length > 260) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    facts.push(clean);
  };

  for (const t of [...turns].reverse()) {
    if (facts.length >= 5) break;
    if (t.role === "user") {
      const explicit = parseExplicitMemoryNote(t.text);
      if (explicit) push(explicit);
      else if (t.text.trim().length >= 20 && t.text.trim().length <= 180) {
        push(`Cel: ${t.text.trim()}`);
      }
    } else if (t.role === "agent") {
      const textBlocks = t.blocks
        .filter((b): b is Extract<typeof b, { kind: "text" }> => b.kind === "text")
        .map((b) => b.text)
        .join("\n");
      for (const line of textBlocks.split(/\r?\n/)) {
        if (facts.length >= 5) break;
        const bullet = line.trim().match(/^[-•*]\s+(.+)$/);
        if (bullet) push(bullet[1]);
      }
    }
  }
  return facts;
}

/** Formats active project memory for automatic injection into the first message of a session. */
export function formatMemoryPrompt(projectPath: string | null | undefined): string {
  const mem = getProjectMemory(projectPath);
  if (!mem.enabled || mem.items.length === 0) return "";
  const lines = mem.items.slice(0, 20).map((i) => `- ${i.text}`);
  return `[Pamięć projektu — zapamiętany kontekst, bierz go pod uwagę]\n${lines.join("\n")}`;
}
