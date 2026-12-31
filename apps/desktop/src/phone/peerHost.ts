import type { AgentInfo, ChangeApplies, HistorySession, Layout, PeerBoard, PeerCatalog, PeerChat, PeerOlder, PeerRights, PeerTalk, PeerTalkAsk, PeerTalks, PeerTile, RemoteDevice } from "@desk2/protocol";
import { PEER_AWAY, PEER_SETTINGS } from "@desk2/protocol";
import { BACKGROUND_KEY, backgroundApi, type BackgroundView } from "@/lib/background";
import type { Catalog } from "@/lib/chatChoices";
import { taskWaits } from "@/lib/childReports";
import { configureChat } from "@/lib/botThread";
import { getHistoryWindow, loadOlderHistory } from "@/lib/chatHistory";
import type { AgentTurn, Block, Turn } from "@/lib/chatModel";
import type { ChatChange, PickedAttachment, Thread } from "@/lib/chatStore";
import { sessionTileViews } from "@/lib/chatUi";
import { forgetTileChat, isLoose, TRANSCRIPT_ROW } from "@/lib/keptChats";
import { inboxNow } from "@/lib/notices";
import { quietThreads } from "@/lib/quietThreads";
import { loadHistory } from "@/lib/screenLive";
import { hasAntigravity, sessionOverrides } from "@/lib/sessionOverrides";
import { talkRows } from "@/lib/talkRows";
import { tileChatId } from "@/lib/tileChat";
import { lookers } from "@/peer/lookers";
import type { PhoneParts } from "./bridge";

// What this window answers to another computer of the owner (`src-tauri/src/peer`). It gives the conversation in the
// window's own shape, so that the same chat draws it there.

export type PeerHostAsk =
  | { kind: "peerBoard"; from: string; after?: string | null; wait?: number }
  | { kind: "peerTalks"; from: string; after?: string | null; wait?: number }
  | { kind: "peerNewTalk" }
  | { kind: "peerTalk"; slug: string; act: PeerTalkAsk["act"]; project?: string | null }
  | { kind: "peerChats"; from: string; want: { slug: string; after?: string | null; have?: string[] }[]; wait?: number }
  | { kind: "peerOlder"; slug: string; before: string }
  | { kind: "peerSay"; key: string; slug: string; text: string; files: PickedAttachment[] }
  | { kind: "peerAnswer"; slug: string; request: string; allow: boolean; always: boolean; answers: Record<string, string> }
  | { kind: "peerConfigure"; slug: string; change: Record<string, unknown> }
  | { kind: "peerQueueSend"; slug: string; id: string }
  | { kind: "peerCatalog" }
  | { kind: "peerOpened"; slug: string };

/** What the bridge of the phone already does for one conversation. */
export interface PeerTools {
  tile: (slug: string) => string | null;
  /** The chat behind a slug, of a tile or of Rozmowy; null: a terminal. Fails when a conversation is gone. */
  chat: (slug: string) => Promise<string | null>;
  history: () => Promise<{ transcripts: HistorySession[]; botSessions: ReadonlySet<string> }>;
  newTalk: () => Promise<string>;
  moveTalk: (slug: string, path: string) => Promise<unknown>;
  deliver: (id: string, text: string, files: PickedAttachment[]) => Promise<void>;
  shown: (slug: string) => Promise<unknown>;
  catalog: () => Promise<Catalog | undefined>;
}

/** A frame holds 1 MB of UTF-8, with room for the rest of the answer. */
const MAX_BYTES = 640 * 1024;
const MAX_TURN = 400 * 1024;
const MAX_TURNS = 60;
/** Words of an answer go out at most this often, and less often when the turn is long: it goes whole each time. */
const WORDS_MS = 250;
const WORDS_MAX_MS = 2_000;
const TICK_MS = 700;
const KEYS = "desk2.peer-keys";
const MAX_KEYS = 300;
/** Removed conversations that the other computer can still bring back. */
const MAX_REMOVED = 20;
const NO_BACKGROUND: BackgroundView[] = [];

/** Only how things look and what they are called. What the owner set for this computer stays here. */
const LAYOUT = [
  "version", "lanes", "autostart", "titles", "colors", "projectColors", "projectIcons", "projectGroups", "projectGroupOf", "projectOrder", "projectLanes", "sessionOrder", "pinned", "unread",
  "muted", "statuses", "hiddenProjects", "autoLayout", "columns", "tileLayout", "tileLayouts", "permDefault", "agentPerms", "chatCards", "pictures",
] as const;

const utf8 = new TextEncoder();
const later = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Short and the same for the same text. */
export function revOfText(text: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 33) + c) | 0;
  }
  return `${text.length.toString(36)}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n… [${text.length - max}]` : text);
/** The end says how a command went. */
const ending = (text: string, max: number) => (text.length > max ? `[${text.length - max}] …\n${text.slice(-max)}` : text);

/** A file that an agent writes is a field of its request: it stays JSON, only shorter. */
function shortInput(input: string, max: number): string {
  if (input.length <= max) return input;
  try {
    const fields = JSON.parse(input) as Record<string, unknown>;
    return JSON.stringify(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? cut(v, Math.floor(max / 4)) : JSON.stringify(v).length > max / 4 ? null : v])));
  } catch {
    return cut(input, max);
  }
}

function shortBlocks(blocks: Block[], max: number): Block[] {
  return blocks.map((b) => {
    if (b.kind === "subagent") return { ...b, children: shortBlocks(b.children, max) };
    if (b.kind !== "tool") return b;
    return {
      ...b, input: shortInput(b.input, max * 2), ...(b.output !== undefined && { output: ending(b.output, max) }),
      ...(b.changes && { changes: b.changes.map((c) => ({ ...c, hunks: c.hunks.slice(0, 40).map((h) => ({ ...h, lines: h.lines.slice(0, 200).map((l) => cut(l, 400)) })) })) }),
    };
  });
}

interface Packed { rev: string; bytes: number; turn: Turn }
/** A turn is never changed, a new one takes its place: each is written out only once. */
const packed = new WeakMap<Turn, Packed>();

export function packTurn(turn: Turn): Packed {
  const known = packed.get(turn);
  if (known) return known;
  let out = turn;
  let text = JSON.stringify(turn);
  let bytes = utf8.encode(text).length;
  for (const max of [40_000, 8_000, 1_000, 200]) {
    if (bytes <= (max === 40_000 ? 60_000 : MAX_TURN)) break;
    out = turn.role === "agent" ? { ...turn, blocks: shortBlocks(turn.blocks, max) } satisfies AgentTurn
      : turn.role === "shell" ? { ...turn, output: ending(turn.output, max) } : { ...turn, text: cut(turn.text, max * 8) };
    text = JSON.stringify(out);
    bytes = utf8.encode(text).length;
  }
  const made = { rev: revOfText(text), bytes, turn: out };
  packed.set(turn, made);
  return made;
}

/** The newest turns that fit one answer, or those just before `end`. Always at least one. */
export function fitTurns(turns: readonly Turn[], end = turns.length): { from: number; packed: Packed[] } {
  const out: Packed[] = [];
  let bytes = 0;
  let from = end;
  while (from > 0 && out.length < MAX_TURNS) {
    const one = packTurn(turns[from - 1]!);
    bytes += one.bytes;
    if (out.length && bytes > MAX_BYTES) break;
    out.unshift(one);
    from--;
  }
  return { from, packed: out };
}

export class PeerHost {
  /** When the words of agents went out last to each computer, and how much that was. */
  private sent = new Map<string, { at: number; bytes: number }>();
  /** Ends the request that a computer has held here. */
  private held = new Map<string, (bye?: boolean) => void>();
  /** The same for the list. */
  private boards = new Map<string, (bye?: boolean) => void>();
  /** The same for the list of Rozmowy. */
  private lists = new Map<string, (bye?: boolean) => void>();
  /** The rows that each computer has, as they were written out: only what changed goes there. */
  private given = new Map<string, { rev: string; order: string; rows: Map<string, string> }>();
  private removed = new Map<string, () => void>();
  private quiet: () => Thread[];
  private board: { from: unknown[]; board: PeerBoard } | null = null;

  constructor(private p: PhoneParts, private tools: PeerTools, private storage: Pick<Storage, "getItem" | "setItem"> | null) {
    this.quiet = quietThreads(p.store);
  }

  answer(ask: PeerHostAsk): Promise<unknown> {
    switch (ask.kind) {
      case "peerBoard": return this.showBoard(ask);
      case "peerTalks": return this.talks(ask);
      case "peerNewTalk": return this.tools.newTalk().then((id) => ({ slug: `talk:${id}` }));
      case "peerTalk": return this.talk(ask);
      case "peerChats": return this.chats(ask);
      case "peerOlder": return this.older(ask.slug, ask.before);
      case "peerSay": return this.say(ask);
      case "peerAnswer": return this.decide(ask);
      case "peerConfigure": return this.configure(ask);
      case "peerQueueSend": return this.sendQueued(ask);
      case "peerCatalog": return this.catalog();
      case "peerOpened": return this.opened(ask.slug);
    }
  }

  // ---- the list ----------------------------------------------------------------------------------------------

  private async showBoard({ from, after, wait = 0 }: Extract<PeerHostAsk, { kind: "peerBoard" }>) {
    if (after === PEER_AWAY) {
      this.boards.get(from)?.(true);
      this.held.get(from)?.(true);
      this.lists.get(from)?.(true);
      return { rev: PEER_AWAY, same: true };
    }
    this.boards.get(from)?.();
    const answered = lookers.asks(from);
    let over = false;
    let left = false;
    let wake = () => {};
    const end = (bye = false) => { over = true; left = bye; wake(); };
    this.boards.set(from, end);
    try {
      const until = Date.now() + wait * 1000;
      for (;;) {
        const board = this.readBoard();
        if (!board) throw new Error(this.p.desk().tr("Okno Deska jeszcze się wczytuje."));
        const rights = this.rightsOf(from);
        const rev = rights ? `${board.rev}-${[rights.sessions, rights.approvals, rights.files].map(Number).join("")}` : board.rev;
        if (rev !== after) {
          // Whoever says goodbye and still gets something has read it, and that is seen here.
          left = false;
          return { ...board, rev, ...(rights && { rights }) };
        }
        if (over || Date.now() >= until) return { rev, same: true };
        await Promise.race([later(Math.min(TICK_MS, Math.max(0, until - Date.now()))), new Promise<void>((done) => { wake = done; })]);
      }
    } finally {
      if (this.boards.get(from) === end) this.boards.delete(from);
      answered(left);
    }
  }

  /** Only told to the other computer, so that it does not offer what would be refused: the core checks every request itself. */
  private rightsOf(node: string): PeerRights | null {
    const rights = this.p.qc.getQueryData<RemoteDevice[]>(["remote-devices"])?.find((d) => d.nodeId === node)?.rights;
    return rights ? { sessions: rights.sessions, approvals: rights.approvals, files: rights.files } : null;
  }

  /** Read again only when something in it is another object than before; the words of agents are not in it. */
  private readBoard(): PeerBoard | null {
    const desk = this.p.desk();
    const { sessions, hiddenSessions, layout, projects, agents, flows, states, branches, dirtyCounts, missingFolders, home, owner, restoring } = desk;
    if (!layout) return null;
    const threads = this.quiet();
    const all = [...sessions, ...hiddenSessions];
    // A chat that nobody opened since the start has its name only in the index, which may come after the first answer.
    const kept = this.p.kept.tileNames();
    const names = all.map((s) => kept.get(s.slug));
    const flowNames = all.map((s) => flows.get(s.slug)?.title);
    const from = [sessions, hiddenSessions, layout, projects, agents, states, branches, dirtyCounts, missingFolders, threads, home, owner, restoring, JSON.stringify([names, flowNames])];
    if (this.board && this.board.from.every((part, i) => part === from[i])) return this.board.board;
    const looks = sessionOverrides(threads, agents, { sessions: all, layout, flows });
    const chats = all.map((s, i): PeerTile => {
      const view = sessionTileViews.peek(s.slug, s.agent, layout, flows.has(s.slug));
      const ask = threads.find((t) => t.meta.id === tileChatId(s.slug))?.chat.pending;
      const look = looks.get(s.slug);
      return {
        slug: s.slug, view, ...(look && { look: { ...look, ...(flowNames[i] && { title: flowNames[i] }) } }), ...(names[i] && { name: names[i] }),
        // The whole request is only in its conversation.
        ...(ask && { asks: { id: ask.id, tool: ask.tool, summary: ask.summary.length > 4_000 ? "" : ask.summary } }),
      };
    });
    const body = {
      ...(restoring && { restoring }), home, owner, projects, sessions, hidden: hiddenSessions, states, branches: [...branches], dirty: [...dirtyCounts], missing: [...(missingFolders ?? [])],
      layout: Object.fromEntries(LAYOUT.flatMap((k) => (layout[k as keyof Layout] === undefined ? [] : [[k, layout[k as keyof Layout]]]))) as Partial<Layout>,
      agents: agents.map(aboutAgent), chats,
    };
    const board = { ...body, rev: revOfText(JSON.stringify(body)) };
    this.board = { from, board };
    return board;
  }

  // ---- Rozmowy -----------------------------------------------------------------------------------------------

  private async talks({ from, after, wait = 0 }: Extract<PeerHostAsk, { kind: "peerTalks" }>): Promise<PeerTalks> {
    this.lists.get(from)?.();
    const answered = lookers.asks(from);
    let over = false;
    let left = false;
    let wake = () => {};
    const end = (bye = false) => { over = true; left = bye; wake(); };
    this.lists.set(from, end);
    try {
      const until = Date.now() + wait * 1000;
      const history = await this.tools.history();
      for (;;) {
        const all = await this.readTalks(history);
        const { rows, cut: more } = fitTalks(all);
        const now = { rows: new Map(rows.map((r) => [r.slug, JSON.stringify(r)])), order: rows.map((r) => r.slug).join("\n"), rev: "" };
        now.rev = revOfText(`${more}\n${[...now.rows.values()].join("\n")}`);
        if (now.rev !== after) {
          left = false;
          const had = this.given.get(from);
          this.given.set(from, now);
          // Only on top of exactly what that computer has: an answer may have been lost on the way.
          if (!after || had?.rev !== after) return { rev: now.rev, rows, order: rows.map((r) => r.slug), cut: more };
          return { rev: now.rev, part: true, rows: rows.filter((r) => had.rows.get(r.slug) !== now.rows.get(r.slug)), ...(had.order !== now.order && { order: rows.map((r) => r.slug) }), cut: more };
        }
        if (over || Date.now() >= until) return { rev: now.rev, same: true };
        await Promise.race([later(Math.min(TICK_MS, Math.max(0, until - Date.now()))), new Promise<void>((done) => { wake = done; })]);
      }
    } finally {
      if (this.lists.get(from) === end) this.lists.delete(from);
      answered(left);
    }
  }

  private list: { from: unknown[]; rows: PeerTalk[] } | null = null;

  /** The list as Rozmowy shows it here, without the temporary ones: they are for nobody else. */
  private async readTalks({ transcripts, botSessions }: Awaited<ReturnType<PeerTools["history"]>>): Promise<PeerTalk[]> {
    const { kept, queue, qc, desk } = this.p;
    const background = await qc.fetchQuery({ queryKey: BACKGROUND_KEY, queryFn: backgroundApi.view, staleTime: 3_000, retry: false }).catch(() => NO_BACKGROUND);
    const { layout, agents, tr } = desk();
    if (!layout) throw new Error(tr("Okno Deska jeszcze się wczytuje."));
    const threads = this.quiet();
    const records = kept.loose();
    const notices = inboxNow();
    const waits = threads.filter((t) => isLoose(t) && taskWaits(queue, t.meta.id)).map((t) => t.meta.id);
    const from = [threads, records, notices, background, layout.saved, agents, tr, transcripts, botSessions, waits.join()];
    if (this.list && this.list.from.every((part, i) => part === from[i])) return this.list.rows;
    // The names that the owner saved conversations under.
    const names = new Map(Object.values(layout.saved ?? {}).flatMap((all) => Object.entries(all)));
    const mine = (sessionId: string | null | undefined) => !botSessions.has(sessionId ?? "");
    const rows = talkRows({
      threads: threads.filter((t) => isLoose(t) && !t.meta.temporary && mine(t.chat.sessionId)), records: records.filter((r) => mine(r.sessionId)), transcripts: transcripts.filter((t) => mine(t.id)),
      queued: (id) => waits.includes(id), notices, background, agyInstalled: hasAntigravity(agents), live: loadHistory(this.storage), tr,
    }).map(({ id, title, projectName, at, agent, preview, byMe, status, unread, now, wakesAt, screenLive, liveCommand, liveDurationMs, liveActions, sessionId }): PeerTalk => ({
      slug: `talk:${id}`, title: cut(names.get(sessionId ?? "") ?? title, 300), projectName, at, ...(agent && { agent }), ...(preview && { preview, byMe: !!byMe }), status, unread, ...(now && { now }), ...(wakesAt && { wakesAt }),
      ...(screenLive && { screenLive, ...(liveCommand && { liveCommand: cut(liveCommand, 300) }), ...(liveDurationMs !== undefined && { liveDurationMs }), ...(liveActions !== undefined && { liveActions }) }),
    }));
    this.list = { from, rows };
    return rows;
  }

  private async talk({ slug, act, project }: Extract<PeerHostAsk, { kind: "peerTalk" }>): Promise<unknown> {
    const { store, kept, queue, desk } = this.p;
    const id = slug.slice("talk:".length);
    if (act === "open") return { slug: `talk:${await this.tools.chat(slug)}` };
    if (act === "move") return this.tools.moveTalk(slug, project ?? "");
    if (act === "restore") {
      const back = this.removed.get(id);
      if (!back) throw new Error(desk().tr("Nie ma już zapisu tej rozmowy."));
      this.removed.delete(id);
      back();
      return {};
    }
    const thread = store.get(id);
    if (act === "discard") {
      // Made for the other computer and left empty. Whatever anybody wrote in it, there or here, stays.
      const empty = thread && isLoose(thread) && !thread.meta.temporary && !thread.chat.turns.length && !thread.chat.sessionId && !thread.chat.busy
        && !queue.list(id).length && !kept.loose().some((r) => r.id === id) && !kept.tabs.get().ids.includes(id);
      if (empty) await store.close(id);
      return {};
    }
    // Only what stands on that list. The transcript of a terminal belongs to its agent.
    if (id.startsWith(TRANSCRIPT_ROW) || !(await this.readTalks(await this.tools.history())).some((r) => r.slug === slug)) throw new Error(desk().tr("Nie ma już zapisu tej rozmowy."));
    this.removed.set(id, kept.remove(id));
    for (const old of [...this.removed.keys()].slice(0, -MAX_REMOVED)) this.removed.delete(old);
    return {};
  }

  // ---- the conversations -------------------------------------------------------------------------------------

  private async chats({ from, want, wait = 0 }: Extract<PeerHostAsk, { kind: "peerChats" }>): Promise<{ chats: PeerChat[] }> {
    const { store, queue, kept } = this.p;
    this.held.get(from)?.();
    let over = false;
    let wake = () => {};
    let left = false;
    const end = (bye = false) => { over = true; left = bye; wake(); };
    this.held.set(from, end);
    const answered = lookers.asks(from);
    const until = Date.now() + wait * 1000;
    // One that is gone is answered as a terminal is: there is no chat.
    const ids = await Promise.all(want.map(async (w) => ({ ...w, id: await this.tools.chat(w.slug).catch(() => null) })));
    let news = false;
    const off = ids.flatMap(({ id }) => (id ? [store.subscribeThread(id, () => { news = true; wake(); }), queue.subscribe(() => { news = true; wake(); })] : []));
    /** Until something happens in one of them, or for `ms`. */
    const pause = (ms: number) => new Promise<void>((done) => {
      const timer = setTimeout(() => wake(), ms);
      wake = () => { clearTimeout(timer); wake = () => {}; done(); };
    });
    try {
      await Promise.all(ids.map(({ id }) => id && kept.ensureLoaded(id)));
      for (;;) {
        store.flush();
        news = false;
        const now = ids.map((w) => (w.id ? { ...this.readChat(w.slug, w.id, w.have ?? []), after: w.after } : { answer: { slug: w.slug, terminal: true as const }, bytes: 0, words: false, after: w.after }));
        const changed = now.filter(({ answer, after }) => (answer.terminal ? after !== "terminal" : answer.rev !== after));
        const last = this.sent.get(from);
        // Words wait for each other; a question, a stop or an error goes at once.
        const gap = last && changed.every((c) => c.words) ? Math.min(WORDS_MAX_MS, Math.max(WORDS_MS, last.bytes / 100)) - (Date.now() - last.at) : 0;
        if (changed.length && (gap <= 0 || over)) {
          let bytes = 0;
          // What does not fit comes with the next request, which finds it changed still.
          const fits = changed.filter((c, i) => { bytes += c.bytes; return i === 0 || bytes <= MAX_BYTES; });
          this.sent.set(from, { at: Date.now(), bytes: fits.reduce((sum, c) => sum + c.bytes, 0) });
          left = false;
          return { chats: fits.map((c) => c.answer) };
        }
        const rest = until - Date.now();
        if (rest <= 0 || over) return { chats: [] };
        if (changed.length) await later(Math.min(gap, rest));
        else if (!news) await pause(rest);
      }
    } finally {
      off.forEach((fn) => fn());
      if (this.held.get(from) === end) this.held.delete(from);
      answered(left);
    }
  }

  private readChat(slug: string, id: string, have: readonly string[]): { answer: PeerChat; bytes: number; words: boolean } {
    const { store, queue } = this.p;
    const thread = store.get(id);
    if (!thread) return { answer: { slug, terminal: true }, bytes: 0, words: false };
    const { turns, ...chat } = thread.chat;
    const { botContext: _own, ...meta } = thread.meta;
    const { from, packed } = fitTurns(turns);
    const rest = {
      meta: { ...meta } as Record<string, unknown>, chat: chat as unknown as Record<string, unknown>,
      queue: queue.list(id).map((m) => ({ ...m, attachments: m.attachments.map((a) => ({ ...a, image: null })) })),
      cut: from > 0 || more(id),
    };
    const revs = packed.map((t) => t.rev);
    const news = packed.filter((t) => !have.includes(t.rev));
    return {
      answer: { slug, rev: revOfText(revs.join() + JSON.stringify(rest)), ...rest, revs, turns: news.map(wired) },
      bytes: news.reduce((sum, t) => sum + t.bytes, 0),
      words: thread.chat.busy && !thread.chat.pending && news.length < 2,
    };
  }

  private async older(slug: string, before: string): Promise<PeerOlder | null> {
    const { store } = this.p;
    const id = await this.tools.chat(slug);
    if (!id) return null;
    const at = () => store.get(id)?.chat.turns.findIndex((t) => t.id === before) ?? -1;
    if (at() === 0 && more(id)) await loadOlderHistory(id);
    const { from, packed } = fitTurns(store.get(id)?.chat.turns ?? [], Math.max(0, at()));
    return { turns: packed.map(wired), cut: from > 0 || more(id) };
  }

  private async say({ key, slug, text, files }: Extract<PeerHostAsk, { kind: "peerSay" }>) {
    const id = await this.tools.chat(slug);
    if (!id) return null;
    // Kept on the disk: the other computer asks again also after this Desk was started anew.
    if (!this.remember(key)) return {};
    try {
      await this.p.kept.ensureLoaded(id);
      await this.tools.deliver(id, text, files);
    } catch (e) {
      this.keys(this.keys().filter((k) => k !== key));
      throw e;
    }
    return {};
  }

  private keys(next?: string[]): string[] {
    if (next) {
      this.known = next.slice(-MAX_KEYS);
      try { this.storage?.setItem(KEYS, JSON.stringify(this.known)); } catch { /* still in memory */ }
    }
    if (!this.known) {
      try { this.known = JSON.parse(this.storage?.getItem(KEYS) ?? "[]") as string[]; } catch { this.known = []; }
    }
    return this.known;
  }
  private known: string[] | null = null;

  private remember(key: string): boolean {
    if (this.keys().includes(key)) return false;
    this.keys([...this.keys(), key]);
    return true;
  }

  /** Only to the very request that stands there: a late yes, or one to another question, does nothing. */
  private async decide({ slug, request, allow, always, answers }: Extract<PeerHostAsk, { kind: "peerAnswer" }>) {
    const { store } = this.p;
    const id = await this.tools.chat(slug);
    if (!id) return null;
    if (store.get(id)?.chat.pending?.id !== request) return { stale: true };
    const done = allow && Object.keys(answers).length ? await store.answerQuestion(id, request, answers) : await store.answerPending(id, request, allow, always);
    return done ? {} : { stale: true };
  }

  private async configure({ slug, change }: Extract<PeerHostAsk, { kind: "peerConfigure" }>): Promise<{ applies: ChangeApplies } | null> {
    const { store, qc, desk } = this.p;
    const { tr, accounts } = desk();
    const id = await this.tools.chat(slug);
    const before = id ? store.get(id)?.meta : undefined;
    if (!id || !before) return null;
    // Rust has looked at the names already; here at the values that name something on this computer.
    const clean = Object.fromEntries(PEER_SETTINGS.flatMap((k) => (k in change ? [[k, change[k] ?? undefined]] : []))) as ChatChange;
    if (clean.account && !accounts.some((a) => a.id === clean.account)) throw new Error(tr("Tego konta nie ma w Desku."));
    if (!await configureChat(store, qc, id, clean)) throw new Error(tr("Tej zmiany nie da się zrobić w tej rozmowie."));
    return { applies: store.applies(id, before) };
  }

  private async sendQueued({ slug, id: item }: Extract<PeerHostAsk, { kind: "peerQueueSend" }>) {
    const id = await this.tools.chat(slug);
    if (!id) return null;
    this.p.queue.sendNow(id, item);
    return {};
  }

  private async catalog(): Promise<PeerCatalog> {
    const { agents, accounts } = this.p.desk();
    return { catalog: await this.tools.catalog() ?? null, agents: agents.map(aboutAgent), accounts: accounts.map(({ id, agent, name, isDefault, builtin }) => ({ id, agent, name, isDefault, builtin })) };
  }

  /** A session that the other computer has just opened. What this window shows stays. */
  private async opened(slug: string) {
    const { store, kept } = this.p;
    // An earlier session had this slug: its conversation is not this one's.
    forgetTileChat(slug);
    if (store.get(tileChatId(slug))) kept.remove(tileChatId(slug));
    sessionTileViews.choose(slug, "chat");
    await this.tools.shown(slug);
    this.tools.tile(slug);
    return {};
  }
}

/** The newest conversations that fit one answer. */
function fitTalks(all: PeerTalk[]): { rows: PeerTalk[]; cut: number } {
  let bytes = 0;
  const end = all.findIndex((r) => (bytes += utf8.encode(JSON.stringify(r)).length + 60) > MAX_BYTES);
  return end < 0 ? { rows: all, cut: 0 } : { rows: all.slice(0, end), cut: all.length - end };
}

const wired = ({ rev, turn }: Packed) => ({ rev, turn: turn as unknown as Record<string, unknown> });

const more = (id: string) => {
  const window = getHistoryWindow(id);
  return window.diskPrefix > 0 || window.hasMoreTranscript;
};

/** Without the advice how to install: that is for whoever sits there. */
const aboutAgent = ({ id, name, installed, command, acp, acpModes, brake }: AgentInfo) => ({ id, name, installed, command, acp, acpModes, brake });
