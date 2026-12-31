// The list of conversations held by voice (Głos → Rozmowy głosowe) and what is read in one of them. No DOM, no Tauri.
import type { HistorySession } from "@desk2/protocol";
import type { Turn } from "./chatModel";
import type { Thread } from "./chatStore";
import { voiceRows, type KeptRecord } from "./keptChats";
import {
  extractLiveSay, isDeskOpening, isLiveConversation, isLiveOpening, isLiveShot, isVoiceConversation, liveSteps, liveUserWords, MAX_SAY_CHARS, type LiveHistoryEntry, type LiveStep,
} from "./screenLive";

/** An agent's own record of a conversation held by voice. */
export const heldByVoice = (s: Pick<HistorySession, "title" | "voice">): boolean => !!s.voice || isVoiceConversation({ title: s.title });
/** Such a record of Ekran na żywo: it can only be read. */
export const heldOnScreen = (title: string): boolean => isLiveConversation(title) || isLiveOpening(title);

/** Names of the screen actions, for `tr`. */
export const STEP_WORD: Record<string, string> = { click: "Kliknięcie", type: "Wpisanie", key: "Klawisz", open: "Otwarcie", label: "Podpis", move: "Ruch kursora" };

export interface VoiceTalk {
  /** Chat id, or `session:<id>` for a conversation known only from its transcript. */
  id: string;
  sessionId: string | null;
  /** "": nothing was said in it. */
  title: string;
  at: number;
  agent: string;
  /** Ekran na żywo: the agent worked on the screen. */
  screen: boolean;
  /** The last sentence; `byMe`: of the person. */
  preview: string;
  byMe: boolean;
  /** Of a live session, when they are known. */
  durationMs?: number;
  actions?: number;
}

const HIDDEN_KEY = "desk2.voice-hidden";
const MAX_HIDDEN = 2_000;
type Store = Pick<Storage, "getItem" | "setItem">;

/** Sessions taken off the list. Their transcripts belong to the agent's program: Desk only stops showing them here. */
export function hiddenVoice(store: Store | null): Set<string> {
  try {
    const found: unknown = JSON.parse(store?.getItem(HIDDEN_KEY) ?? "[]");
    return new Set(Array.isArray(found) ? found.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function hideVoice(store: Store | null, sessionId: string, hide: boolean): Set<string> {
  const next = hiddenVoice(store);
  next.delete(sessionId);
  if (hide) next.add(sessionId);
  try {
    store?.setItem(HIDDEN_KEY, JSON.stringify([...next].slice(-MAX_HIDDEN)));
  } catch { /* full storage: it is hidden until the next start */ }
  for (const told of hiddenWatchers) told(next);
  return next;
}

const hiddenWatchers = new Set<(hidden: Set<string>) => void>();
/** One can be taken off the list from a phone while the list is on the screen here. Returns the way to stop. */
export function watchHiddenVoice(told: (hidden: Set<string>) => void): () => void {
  hiddenWatchers.add(told);
  return () => void hiddenWatchers.delete(told);
}

export interface VoiceSources {
  threads: Thread[];
  records: KeptRecord[];
  sessions: HistorySession[];
  botSessions: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
  /** Names the person gave, by session. */
  saved: ReadonlyMap<string, string>;
  /** What Ekran na żywo noted about its sessions: older ones know their command only from there. */
  log: readonly LiveHistoryEntry[];
}

/** Every conversation held by voice, newest first. */
export function voiceTalks({ threads, records, sessions, botSessions, hidden, saved, log }: VoiceSources): VoiceTalk[] {
  const spoken = sessions.filter(heldByVoice);
  const byId = new Map(spoken.map((s) => [s.id, s]));
  return voiceRows(threads, records, spoken).flatMap((r): VoiceTalk[] => {
    const session = r.sessionId ? byId.get(r.sessionId) : undefined;
    if (r.temporary || (r.sessionId && (botSessions.has(r.sessionId) || hidden.has(r.sessionId)))) return [];
    const noted = r.screenLive && !r.liveCommand
      ? log.find((e) => Math.abs(e.startedAt + e.durationMs - r.at) < 10_000 || Math.abs(e.startedAt - r.at) < 10_000) : undefined;
    const own = isLiveConversation(r.title) || isDeskOpening(r.title) ? "" : r.title;
    // Named by Desk's opening: the person said nothing, and the answer to it is no part of the talk.
    const last = isDeskOpening(r.title) ? null : session?.last;
    return [{
      id: r.id,
      sessionId: r.sessionId,
      title: (r.sessionId && saved.get(r.sessionId)) || r.liveCommand || noted?.title || own,
      at: r.at,
      agent: r.agent ?? "claude",
      screen: !!r.screenLive || heldOnScreen(r.title),
      preview: r.preview ?? last?.text ?? "",
      byMe: r.preview ? !!r.byMe : !!last?.mine,
      durationMs: r.liveDurationMs ?? noted?.durationMs,
      actions: r.liveActions ?? noted?.actions,
    }];
  });
}

export interface VoiceLine {
  id: string;
  mine: boolean;
  text: string;
  at: number;
  /** What the agent did on the screen before or after these words. */
  steps: LiveStep[];
  /** How many tools it used, when that is all there is to say. */
  tools: number;
  error: string | null;
}

/**
 * The turns of a held-Fn question or a call without what Desk itself put in: its opening with the "OK" to it, its notes and
 * the picture of the screen.
 */
export function spokenTurns(turns: readonly Turn[]): Turn[] {
  const out: Turn[] = [];
  let opened = false;
  for (const turn of turns) {
    if (turn.role === "user") {
      opened = isDeskOpening(turn.text);
      if (!opened && !turn.text.startsWith("[Desk:")) out.push({ ...turn, attachments: turn.attachments.filter((path) => !isLiveShot(path)) });
      continue;
    }
    const said = turn.role === "agent" ? turn.blocks.map((b) => (b.kind === "text" ? b.text : "")).join("").trim() : "";
    if (!(opened && /^ok\.?$/i.test(said))) out.push(turn);
    opened = false;
  }
  return out;
}

/** A conversation as it was heard: the words of both sides, without what Desk wrote to the agent and without its JSON. */
export function voiceLines(turns: readonly Turn[], screen: boolean): VoiceLine[] {
  const out: VoiceLine[] = [];
  for (const turn of turns) {
    if (turn.role === "user") {
      const text = screen ? liveUserWords(turn.text) : turn.text.trim();
      if (text && !isDeskOpening(text) && !text.startsWith("[Desk:")) out.push({ id: turn.id, mine: true, text, at: turn.at, steps: [], tools: 0, error: null });
    } else if (turn.role === "agent") {
      const steps = screen ? liveSteps(turn) : [];
      const text = screen ? extractLiveSay(turn, MAX_SAY_CHARS) : turn.blocks.flatMap((b) => (b.kind === "text" && b.text.trim() ? [b.text.trim()] : [])).join("\n\n");
      const tools = screen ? 0 : turn.blocks.filter((b) => b.kind === "tool").length;
      const before = out.at(-1);
      if (before && !before.mine && !text && !turn.error) {
        // Steps of one task come in several answers: they stand together.
        before.steps = [...before.steps, ...steps];
        before.tools += tools;
      } else if (text || steps.length || tools || turn.error) out.push({ id: turn.id, mine: false, text, at: turn.at, steps, tools, error: turn.error });
    }
  }
  // The answer to Desk's own opening ("OK") was not a part of the talk.
  const opened = !screen && turns.some((t) => t.role === "user" && isDeskOpening(t.text));
  return opened && out[0] && !out[0].mine && /^ok\.?$/i.test(out[0].text) ? out.slice(1) : out;
}
