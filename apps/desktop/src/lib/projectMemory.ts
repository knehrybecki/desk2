// The shared memory of a project. The core keeps it, checks it and gives it to the agents (project_memory.rs); here are
// its words and the way into it from a conversation.
import { useCallback, useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { MemoryCategory, MemoryProblem, ProjectMemory } from "@desk2/protocol";
import { api } from "./api";
import { agentLabel } from "./chatChoices";
import type { Turn } from "./chatModel";

type Tr = (text: string) => string;

/** In the order of the list. The core says the Polish word to the agents. */
export const MEMORY_CATEGORIES: readonly { id: MemoryCategory; word: string }[] = [
  { id: "rule", word: "Zasada" },
  { id: "decision", word: "Decyzja" },
  { id: "pitfall", word: "Pułapka" },
  { id: "convention", word: "Konwencja" },
  { id: "exclusion", word: "Wykluczenie" },
];

export const categoryWord = (id: MemoryCategory): string => MEMORY_CATEGORIES.find((c) => c.id === id)?.word ?? id;

/** Who a fact comes from, when that is not an agent. */
const WRITERS: Record<string, string> = { owner: "Ty", talk: "Z rozmowy", old: "Dotychczasowa pamięć" };

export const isMemoryAgent = (by: string): boolean => !(by in WRITERS);
export const memoryWriter = (by: string, tr: Tr): string => (isMemoryAgent(by) ? agentLabel(by === "agy" ? "gemini" : by) : tr(WRITERS[by]));

export function problemText(problem: MemoryProblem, maxChars: number, tr: Tr): string {
  switch (problem.kind) {
    case "empty": return tr("Wpisz treść faktu.");
    case "long": return tr("Skróć fakt do {n} znaków.").replace("{n}", String(maxChars));
    case "marks": return tr("Użyj jednej linii bez znaczników i znaków sterujących.");
    case "risky": return tr("Możliwy sekret lub próba obejścia zgody. Usuń ryzykowną treść.");
    case "duplicate": return tr("Ten fakt jest już w pamięci.");
    case "full": return tr("Brakuje {n} B. Skróć wpis lub usuń inny fakt.").replace("{n}", String(problem.excess));
  }
}

/** One line in the letters the core counts: a pasted line break is a space. */
export const memoryText = (text: string): string => text.normalize("NFC").replace(/\s+/g, " ").trim();

/** Where the page kept the memory before, for every folder by itself. It stays there as a copy. */
const OLD_KEY = "desk.projectMemory.v1";
let imported: Promise<void> | null = null;

/** Hands the old memory over once in a run of the page; the core takes every entry only once. */
function importOld(): Promise<void> {
  imported ??= (async () => {
    const raw = window.localStorage.getItem(OLD_KEY);
    const old: unknown = raw ? JSON.parse(raw) : null;
    if (!old || typeof old !== "object" || Array.isArray(old)) return;
    const folders = Object.entries(old as Record<string, { enabled?: unknown; items?: unknown }>).flatMap(([folder, memory]) => {
      const items = Array.isArray(memory?.items) ? memory.items.filter((i) => typeof i?.id === "string" && typeof i.text === "string") : [];
      return [[folder, { enabled: memory?.enabled !== false, items: items.map(({ id, text }) => ({ id, text })) }]];
    });
    if (folders.length) await api.projectMemoryImport(Object.fromEntries(folders));
  })().catch(() => { imported = null; });
  return imported;
}

export interface MemoryHandle {
  /** Null: this folder has no memory. Undefined: not read yet, or `error`. */
  memory: ProjectMemory | null | undefined;
  error: boolean;
  reload: () => void;
  /** Shows what a change of the owner gave. */
  take: (next: ProjectMemory | null) => void;
}

export function useProjectMemory(root: string, on: boolean): MemoryHandle {
  const client = useQueryClient();
  const key = useMemo(() => ["project-memory", root], [root]);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      await importOld();
      return api.projectMemoryView(root);
    },
    enabled: on && Boolean(root),
    retry: false,
  });
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void api.onProjectMemoryChanged(() => void client.invalidateQueries({ queryKey: key })).then((stop) => {
      if (gone) stop();
      else off = stop;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [client, key]);
  const { refetch } = query;
  return {
    memory: query.isError ? undefined : query.data,
    error: query.isError,
    reload: useCallback(() => void refetch(), [refetch]),
    take: useCallback((next) => void client.setQueryData(key, next), [client, key]),
  };
}

/** Detects explicit "zapamiętaj: ..." / "remember: ..." user instructions. */
export function parseExplicitMemoryNote(message: string): string | null {
  const m = message.trim().match(/^(?:zapami[ęe]taj|remember(?:\s+that)?)\s*[:,\-–]?\s+(.+)$/i);
  if (!m) return null;
  const note = m[1].trim();
  return note.length >= 4 ? note.slice(0, 400) : null;
}

/** "zapamiętaj: …" in a message. It waits in the queue like any proposal: the message may come from another session. */
export function suggestFromMessage(projectPath: string, message: string, source: string): void {
  const note = parseExplicitMemoryNote(message);
  if (note) void api.projectMemorySuggest(projectPath, [memoryText(note)], true, source).catch(() => {});
}

/** Extracts concise project facts/decisions from the latest turns of a session. */
export function extractMemoryFromTurns(turns: readonly Turn[]): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.replace(/[#`*]+/g, "").replace(/\s+/g, " ").trim();
    if (clean.length < 16 || clean.length > 180) return;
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
