import { useSyncExternalStore } from "react";
import type { HistorySession, PastEvent, Project } from "@desk2/protocol";
import { normalizeProjectPath, rootPathOf } from "@/routes/sessionsModel";
import { CHAT_MODELS } from "./chatCatalog";
import { emptyChat, ended, reduceEvent, type ChatState } from "./chatModel";
import type { CreateOptions } from "./chatStore";
import { normalizeSearch } from "./transcriptionModel";

export type HistoryScope = "folder" | "project" | "all";
export interface HistoryRequest {
  search: string;
  /** The folder the person is in: a chat's, a tile's. */
  path: string;
}

let request: HistoryRequest | null = null;
const listeners = new Set<() => void>();
const set = (next: HistoryRequest | null) => {
  request = next;
  listeners.forEach((fn) => fn());
};

/** Opens "Historia sesji" over any screen. */
export const openHistory = (path: string, search = "") => set({ path, search });
export const closeHistory = () => {
  if (request) set(null);
};
export const useHistory = () =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, () => request);

const isWithin = (folder: string, root: string) => folder === root || folder.startsWith(root + "/") || folder.startsWith(root + "\\");

/** The project a folder is in, also from a subfolder or a worktree. */
export function projectRoot(path: string, projects: Project[]): string {
  const folder = normalizeProjectPath(path);
  const inside = projects.map((p) => normalizeProjectPath(p.path)).filter((p) => isWithin(folder, p));
  return rootPathOf(inside.reduce((a, b) => (b.length > a.length ? b : a), "") || folder, projects);
}

/** Conversations to show: every word of the search is in the title, the last message, the folder, the branch or the model. */
export function findSessions(sessions: HistorySession[], scope: HistoryScope, path: string, search: string, projects: Project[]): HistorySession[] {
  const words = normalizeSearch(search).split(" ").filter(Boolean);
  const roots = new Map<string, string>();
  const rootOf = (folder: string) => {
    if (!roots.has(folder)) roots.set(folder, projectRoot(folder, projects));
    return roots.get(folder);
  };
  const near = {
    folder: (s: HistorySession) => normalizeProjectPath(s.path) === normalizeProjectPath(path),
    project: (s: HistorySession) => rootOf(s.path) === rootOf(path),
    all: () => true,
  }[scope];
  return sessions.filter((s) => {
    if (!near(s)) return false;
    const text = words.length ? normalizeSearch([s.title, s.last?.text, s.path, s.branch, s.agent, s.model].filter(Boolean).join(" ")) : "";
    return words.every((w) => text.includes(w));
  });
}

export interface HistoryGroup { path: string; sessions: HistorySession[] }

/** By folder; the folder worked in last comes first. */
export function groupSessions(sessions: HistorySession[]): HistoryGroup[] {
  const groups = new Map<string, HistorySession[]>();
  for (const s of sessions) {
    const group = groups.get(s.path);
    if (group) group.push(s);
    else groups.set(s.path, [s]);
  }
  return [...groups].map(([path, list]) => ({ path, sessions: list }));
}

/** What the groups are called: "crm", "crm / apps/web" for a subfolder or a worktree. Folders of one name show their parent instead. */
export function folderNames(paths: string[], projects: Project[]): Map<string, string> {
  const last = (path: string, count = 1) => path.split(/[\\/]/).filter(Boolean).slice(-count).join("/") || path;
  const named = (path: string) => projects.find((p) => normalizeProjectPath(p.path) === normalizeProjectPath(path))?.name ?? last(path);
  const names = paths.map((path) => {
    const folder = normalizeProjectPath(path);
    const root = projectRoot(path, projects);
    if (root === folder) return named(path);
    return `${named(root)} / ${isWithin(folder, root) ? folder.slice(root.length + 1) : named(path)}`;
  });
  const twice = (name: string) => names.indexOf(name) !== names.lastIndexOf(name);
  return new Map(paths.map((path, i) => [path, twice(names[i]) ? last(path, 2) : names[i]]));
}

/** "claude-opus-5-6" → "Opus 5.6". */
export function modelName(id: string): string {
  const known = CHAT_MODELS.find((m) => m.id === id)?.name;
  const [, family, major, minor] = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? [];
  return known ?? (family ? `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}` : id);
}

/** The model a conversation goes on with: its own, when it is known. */
export function resumeModel({ agent, model }: Pick<HistorySession, "agent" | "model">): Pick<CreateOptions, "modelIdx" | "selectedModel"> {
  // "opus" of the catalog stands for every Opus: a conversation goes on with the current one.
  const same = CHAT_MODELS.findIndex((m) => m.agent === agent && (agent === "claude" ? model?.includes(m.id) : model === m.id));
  if (same >= 0) return { modelIdx: same };
  const modelIdx = Math.max(0, CHAT_MODELS.findIndex((m) => m.agent === agent));
  return model ? { modelIdx, selectedModel: { agent, id: model, name: modelName(model), efforts: [], effort: null } } : { modelIdx };
}

/** The messages of a kept conversation, as the chat shows them. */
export function pastChat(events: PastEvent[], session: Pick<HistorySession, "id" | "agent" | "account" | "model">): ChatState {
  let model = session.model;
  let chat = emptyChat();
  for (const event of events) {
    if (event.type === "configuration") model = event.model ?? model;
    chat = reduceEvent(chat, { ...event, chatId: "" }, event.at);
    const last = chat.turns.at(-1);
    if (event.type === "turn_end" && last?.role === "agent") {
      const by = { agent: session.agent, account: session.account, ...(model && { model: modelName(model) }) };
      chat = { ...chat, turns: [...chat.turns.slice(0, -1), { ...last, ...by }] };
    }
  }
  return { ...ended(chat), busy: false, pending: null, sessionId: session.id };
}
