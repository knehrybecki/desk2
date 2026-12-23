import { useSyncExternalStore } from "react";
import type { Layout, SessionInfo } from "@desk2/protocol";
import { legacySessionKey, projectTitleKey, storedSessionKey } from "@/state/sessionParity";
import type { QueuedMessage } from "./messageQueue";
import type { TileView } from "./tileChat";

/** One session for good: its slug alone goes to later sessions too. */
export type SessionRef = Pick<SessionInfo, "slug" | "born">;
export const refOf = ({ slug, born }: SessionRef): SessionRef => ({ slug, born });

/** One closed session: enough to open it again as it was. */
export interface ClosedSession {
  info: SessionInfo;
  title: string;
  manager: boolean;
  view: TileView;
  /** Sessions it gave work to that were open when it was closed. */
  children: SessionRef[];
  /** The session that gave it its work. */
  lead?: SessionRef;
  /** The command of a session that runs a script of the project. */
  command?: string;
  /** Its chat, from `KeptChats.pack`. */
  chat: string | null;
  queue: QueuedMessage[];
}

/** What was closed, or put off the screen, together. */
export interface ClosedRecord {
  id: string;
  at: number;
  kind: "project" | "session";
  name: string;
  path: string;
  /** Only off the screen: the sessions still run. */
  hidden?: boolean;
  /** The project was also taken off the list. */
  removed?: boolean;
  /** The session the person was in. */
  active?: string;
  sessions: ClosedSession[];
  layout: Partial<Layout>;
}

const KEY = "desk2.closed";
export const MAX_RECORDS = 10;
/** The shown history of chats in older records goes first; a chat without it still goes on by its session. */
const MAX_CHARS = 1_500_000;

type ClosedStorage = Pick<Storage, "getItem" | "setItem">;

const withoutHistory = (record: ClosedRecord): ClosedRecord => ({
  ...record,
  sessions: record.sessions.map((s) => {
    if (!s.chat) return s;
    try { return { ...s, chat: JSON.stringify({ ...JSON.parse(s.chat), turns: [] }) }; } catch { return { ...s, chat: null }; }
  }),
});

/** Closed projects and sessions, newest first. They outlive a restart of Desk. */
export class ClosedRecords {
  private listeners = new Set<() => void>();
  private snap: ClosedRecord[];

  constructor(private storage: ClosedStorage | null) {
    this.snap = this.read();
  }

  list = (): ClosedRecord[] => this.snap;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  put(record: ClosedRecord) {
    this.save([record, ...this.snap.filter((r) => r.id !== record.id)].slice(0, MAX_RECORDS));
  }

  drop(id: string) {
    if (this.snap.some((r) => r.id === id)) this.save(this.snap.filter((r) => r.id !== id));
  }

  private save(records: ClosedRecord[]) {
    let size = 0;
    let kept = records.map((record, i) => {
      size += JSON.stringify(record).length;
      return i && size > MAX_CHARS ? withoutHistory(record) : record;
    });
    // The window keeps the whole of them even when the storage is full.
    this.snap = kept;
    for (let step = 0; ; step++) {
      try {
        this.storage?.setItem(KEY, JSON.stringify(kept));
        break;
      } catch {
        if (!kept.length) break;
        kept = step ? kept.slice(0, -1) : kept.map(withoutHistory);
      }
    }
    this.listeners.forEach((fn) => fn());
  }

  private read(): ClosedRecord[] {
    try {
      const found: unknown = JSON.parse(this.storage?.getItem(KEY) ?? "[]");
      return Array.isArray(found) ? found.filter((r): r is ClosedRecord => !!r?.id && Array.isArray(r.sessions) && !!r.layout) : [];
    } catch {
      return [];
    }
  }
}

export const closedRecords = new ClosedRecords((() => { try { return localStorage; } catch { return null; } })());
export const useClosedRecords = () => useSyncExternalStore(closedRecords.subscribe, closedRecords.list);

// --- places in the layout ---

const SESSION_LISTS = ["sessionOrder", "pinned", "unread", "muted", "lensesOff"] as const;
const PROJECT_LISTS = ["projectOrder", "autostart", "extraFolders"] as const;
const MAPS = ["titles", "colors", "statuses", "tileLayouts", "projectLanes", "projectGroupOf", "runs", "tileAccounts", "projectAccounts"] as const;

const inside = (path: string, root: string) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`);
const keysOf = (s: SessionInfo) => [s.slug, storedSessionKey(s), legacySessionKey(s)];

/** The keys of the layout that belong to these sessions, and to the project when it is taken off the list. */
function ownKey(sessions: SessionInfo[], project: string | null) {
  const keys = new Set(sessions.flatMap(keysOf));
  return (key: string) => keys.has(key) || (project !== null && (key === projectTitleKey(project) || inside(key, project)));
}

/** What the layout knows of the sessions that are about to close: names, order, pins, lanes. */
export function layoutOf(layout: Layout, sessions: SessionInfo[], removed: string | null): Partial<Layout> {
  const own = ownKey(sessions, removed);
  const slice: Record<string, unknown> = { lanes: layout.lanes };
  // Whole lists: a place in an order is known by its neighbours.
  for (const key of [...SESSION_LISTS, ...PROJECT_LISTS]) slice[key] = layout[key] ?? [];
  for (const key of MAPS) slice[key] = Object.fromEntries(Object.entries(layout[key] ?? {}).filter(([k]) => own(k)));
  if (removed) slice.slept = (layout.slept ?? []).filter((s) => inside(s.path, removed));
  return slice as Partial<Layout>;
}

/** `now` with the own keys of `before` back beside their old neighbours. */
export function putBack(now: string[], before: string[], own: (key: string) => boolean, rename: (key: string) => string): string[] {
  const list = [...now];
  before.forEach((key, i) => {
    const name = rename(key);
    if (!own(key) || list.includes(name)) return;
    const prev = before.slice(0, i).map(rename).findLast((k) => list.includes(k));
    const next = before.slice(i + 1).map(rename).find((k) => list.includes(k));
    list.splice(prev !== undefined ? list.indexOf(prev) + 1 : next !== undefined ? list.indexOf(next) : list.length, 0, name);
  });
  return list;
}

/** The layout after a record opened again. `opened`: the sessions by the slug they had. */
export function restoredLayout(layout: Layout, record: ClosedRecord, opened: Map<string, SessionInfo>): Partial<Layout> {
  const sessions = record.sessions.map((s) => s.info).filter((s) => opened.has(s.slug));
  const project = record.removed ? record.path : null;
  const own = ownKey(sessions, project);
  const names = new Map(sessions.flatMap((s) => keysOf(s).map((key, i) => [key, keysOf(opened.get(s.slug)!)[i]] as const)));
  const rename = (key: string) => names.get(key) ?? key;
  const before = record.layout;
  const next: Record<string, unknown> = {};

  const lanes = layout.lanes.length ? layout.lanes.map((lane) => [...lane]) : [[]];
  (before.lanes ?? []).forEach((lane, i) => {
    const at = Math.min(i, lanes.length - 1);
    const elsewhere = (key: string) => lanes.some((l, n) => n !== at && l.includes(rename(key)));
    lanes[at] = putBack(lanes[at], lane, (key) => own(key) && !elsewhere(key), rename);
  });
  next.lanes = lanes;
  for (const key of SESSION_LISTS) next[key] = putBack(layout[key] ?? [], before[key] ?? [], own, rename);
  // A slug that is used again may carry marks of the session that had it in between: what was closed wins.
  for (const key of MAPS) {
    next[key] = { ...layout[key], ...Object.fromEntries(Object.entries(before[key] ?? {}).filter(([k]) => own(k)).map(([k, v]) => [rename(k), v])) };
  }
  if (project) {
    for (const key of PROJECT_LISTS) next[key] = putBack(layout[key] ?? [], before[key] ?? [], own, rename);
    next.hiddenProjects = (layout.hiddenProjects ?? []).filter((path) => !inside(project, path));
    const slept = layout.slept ?? [];
    next.slept = [...slept, ...(before.slept ?? []).filter((s) => !slept.some((x) => x.slug === s.slug))];
  }
  return next as Partial<Layout>;
}

// --- opening again ---

export interface RestoreBackend {
  live: () => Promise<SessionInfo[]>;
  /** Opens the session; without `resume` its terminal starts a new conversation. */
  reopen: (session: SessionInfo, depth: number, resume?: string, command?: string) => Promise<string>;
  /** Leaves it without a parent when the slug of `parent` belongs to another session now. */
  place: (slug: string, parent: SessionRef | null, depth: number) => Promise<void>;
  /** The open session that holds a conversation. */
  holder: (conversation: string) => Promise<string | null>;
  keepChat: (slug: string, raw: string) => void;
  keepQueue: (slug: string, conversation: string | null, items: QueuedMessage[]) => void;
}

export interface Restored {
  /** The slug each session had, and the one it has now. */
  slugs: Map<string, string>;
  /** Those that were open in another session already: their chats are there. */
  elsewhere: Set<string>;
  failed: { session: ClosedSession; error: string }[];
}

const conversationOf = (raw: string | null): string | null => {
  try { return (JSON.parse(raw ?? "null") as { sessionId?: string | null } | null)?.sessionId ?? null; } catch { return null; }
};
/** A chat closed in its first answer: the window does not know its conversation yet, the core does. */
export function withConversation(raw: string | null, conversation: string | undefined): string | null {
  if (!raw || !conversation || conversationOf(raw)) return raw;
  try { return JSON.stringify({ ...JSON.parse(raw), sessionId: conversation }); } catch { return raw; }
}
export const depthOf = (s: SessionInfo) => s.depth ?? (s.parent ? 1 : 0);

/** Opens every session of a record in its old conversation and puts them back under their Manager. */
export async function reopenSessions(sessions: ClosedSession[], backend: RestoreBackend): Promise<Restored> {
  const slugs = new Map<string, string>();
  const elsewhere = new Set<string>();
  const failed: Restored["failed"] = [];
  // Those above come first; one after another, so that each gets its old number in the project.
  for (const session of sessions.toSorted((a, b) => depthOf(a.info) - depthOf(b.info))) {
    const { info, chat, command, queue, view } = session;
    const conversation = conversationOf(chat);
    try {
      const holder = conversation && await backend.holder(conversation);
      if (holder) {
        slugs.set(info.slug, holder);
        elsewhere.add(info.slug);
        continue;
      }
      // Before the tile is there: it would start an empty chat.
      const free = !(await backend.live()).some((s) => s.slug === info.slug);
      if (free && chat) backend.keepChat(info.slug, chat);
      let resume = info.sessionId ?? undefined;
      const inTerminal = resume && resume !== conversation ? await backend.holder(resume) : null;
      if (inTerminal && view === "term") {
        slugs.set(info.slug, inTerminal);
        elsewhere.add(info.slug);
        continue;
      }
      // The chat goes on; only the terminal beside it starts anew.
      if (inTerminal) resume = undefined;
      const slug = await backend.reopen(info, depthOf(info), resume, command);
      if (chat && (!free || slug !== info.slug)) backend.keepChat(slug, chat);
      backend.keepQueue(slug, conversation, queue);
      slugs.set(info.slug, slug);
    } catch (e) {
      failed.push({ session, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const live = await backend.live();
  const now = (slug: string | undefined) => live.find((s) => s.slug === slug);
  const placed = new Set(slugs.values());
  for (const { info, lead, children } of sessions) {
    const own = now(slugs.get(info.slug));
    if (!own || elsewhere.has(info.slug)) continue;
    const above = info.parent && slugs.has(info.parent) ? now(slugs.get(info.parent)) : lead;
    await backend.place(own.slug, above ? refOf(above) : null, depthOf(info)).catch(console.warn);
    // Those that stayed open find their Manager again, also under its new slug. Never a later session with the slug of one.
    for (const child of live.filter((s) => !placed.has(s.slug) && children.some((c) => c.slug === s.slug && c.born === s.born))) {
      await backend.place(child.slug, refOf(own), depthOf(child) || depthOf(info) + 1).catch(console.warn);
    }
  }
  return { slugs, elsewhere, failed };
}
