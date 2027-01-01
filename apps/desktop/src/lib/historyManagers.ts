import type { HistorySession } from "@desk2/protocol";
import type { Thread } from "./chatStore";
import type { ClosedRecord } from "./closedProjects";
import type { KeptRecord } from "./keptChats";
import { agentName } from "./projectView";

/** What Desk itself knows of a conversation, beside what is in its file. */
export interface KnownChat { title: string; manager: boolean }

/** Every task from another session starts with these words and ends with Desk's rule: neither says what it is about. */
export const TASK = /^(Zadanie od sesji głównej|Task from the main session):\s*/;
const TASK_RULE = /\n\n(?:Zasada Deska|Desk rule):[\s\S]*$/;

/** By conversation: from the closed projects, the kept chats and the open ones; the newest knowledge wins. `names`: given by the person, by slug. */
export function knownChats(threads: Thread[], kept: KeptRecord[], closed: ClosedRecord[], names: Record<string, string> = {}): Map<string, KnownChat> {
  const known = new Map<string, KnownChat>();
  const add = (id: string | null | undefined, title: string, manager: boolean) => {
    if (id) known.set(id, { title: title.replace(TASK, "").replace(TASK_RULE, "").trim() || known.get(id)?.title || "", manager: manager || !!known.get(id)?.manager });
  };
  for (const record of closed.toReversed()) {
    for (const s of record.sessions) {
      let chat: { sessionId?: string | null } | null = null;
      try { chat = JSON.parse(s.chat ?? "null"); } catch { /* damaged */ }
      // "Claude Code #2" is no title.
      add(chat?.sessionId, s.title.startsWith(agentName(s.info.agent)) ? "" : s.title, s.manager);
    }
  }
  for (const r of kept) add(r.sessionId, (r.tile && names[r.tile]) || r.title, !!r.manager);
  for (const { meta, chat } of threads) if (!meta.mirror) add(chat.sessionId, (meta.tile && names[meta.tile]) || meta.title, !!meta.managerMode);
  return known;
}

/** The list with what the counted one and Desk itself add to it. */
export function withManagers(sessions: HistorySession[], counted: HistorySession[] | undefined, known: Map<string, KnownChat>, keyOf: (s: HistorySession) => string): HistorySession[] {
  const full = new Map(counted?.map((s) => [keyOf(s), s]));
  return sessions.map((s) => {
    const own = known.get(s.id);
    const more = full.get(keyOf(s));
    return { ...s, title: own?.title || s.title, manager: !!(s.manager || more?.manager || own?.manager), messages: s.messages ?? more?.messages ?? null };
  });
}

export interface HistoryRow {
  session: HistorySession;
  /** It stands right under the conversation that gave it its work. */
  under: boolean;
}

/** Conversations of one folder with the sessions of each right under it. */
export function nestRows(sessions: HistorySession[]): HistoryRow[] {
  const ids = new Set(sessions.map((s) => s.id));
  const below = new Map<string, HistorySession[]>();
  for (const s of sessions) if (s.lead && s.lead !== s.id && ids.has(s.lead)) below.set(s.lead, [...below.get(s.lead) ?? [], s]);
  const rows: HistoryRow[] = [];
  const done = new Set<HistorySession>();
  const add = (session: HistorySession, under: boolean) => {
    if (done.has(session)) return;
    done.add(session);
    rows.push({ session, under });
    for (const child of below.get(session.id) ?? []) add(child, true);
  };
  for (const s of sessions) if (!s.lead || s.lead === s.id || !ids.has(s.lead)) add(s, false);
  // Two that name each other belong to nobody.
  for (const s of sessions) add(s, false);
  return rows;
}
