import type { ChatAgent, ChatEvent, ChatPermission } from "@desk2/protocol";
import { chatReducer, emptyChat, type ChatAction, type ChatState } from "./chatModel";
import { CHAT_MODELS, DEFAULT_CHAT, effortArg } from "./chatCatalog";

/** Selected images are snapshots. Keep the bytes out of chat history and logs. */
export interface PickedAttachment { path: string; external: boolean; image: string | null }
export type ChatAttachment = string | PickedAttachment;

export interface ThreadMeta {
  id: string;
  title: string;
  modelIdx: number;
  effort: number;
  perm: ChatPermission;
  /** Folder the agent works in. */
  cwd: string;
  /** Project path (null = clean chat folder). */
  projectPath: string | null;
  projectName: string;
  /** The agent process exists (chat_start succeeded). */
  started: boolean;
  createdAt: number;
  /** Sesje tile (session slug) this chat belongs to. */
  tile: string | null;
  /** The chat is a view of the tile's terminal conversation (mirror.rs), not its own agent. */
  mirror: boolean;
}

export interface Thread { meta: ThreadMeta; chat: ChatState }

/** Backend calls the store needs (chat_* commands); injected so tests need no Tauri. */
export interface ChatBackend {
  /** `resume`: session id of the agent conversation to continue (same agent and folder). */
  start(chatId: string, agent: ChatAgent, cwd: string, model: string | null, effort: string | null, perm: ChatPermission, resume: string | null): Promise<void>;
  send(chatId: string, text: string, attachments: ChatAttachment[]): Promise<void>;
  interrupt(chatId: string): Promise<void>;
  answer(chatId: string, requestId: string, allow: boolean, always: boolean): Promise<void>;
  close(chatId: string): Promise<void>;
}

/** Commands of a tile chat that shows the terminal's own conversation (mirror.rs). */
export interface MirrorBackend {
  open(chatId: string): Promise<void>;
  close(chatId: string): Promise<void>;
  send(chatId: string, text: string, attachments: string[]): Promise<void>;
  interrupt(chatId: string): Promise<void>;
  /** Only for the request the chat shows; refused once the terminal moved on. */
  answer(chatId: string, requestId: string, allow: boolean): Promise<void>;
}

export interface CreateOptions {
  id?: string;
  cwd: string;
  projectPath: string | null;
  projectName: string;
  modelIdx?: number;
  effort?: number;
  perm?: ChatPermission;
  title?: string;
  tile?: string | null;
  /** Agent session to continue with the first message (a recent or saved conversation). */
  sessionId?: string;
  /** Show the tile terminal's own conversation instead of starting an agent (call `attach`). */
  mirror?: boolean;
}

/** Next frame, or 50 ms at the latest (animation frames pause in hidden windows, events must not pile up). */
const schedule = (fn: () => void) => {
  let done = false;
  const once = () => {
    if (!done) {
      done = true;
      fn();
    }
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(once);
  setTimeout(once, typeof requestAnimationFrame === "function" ? 50 : 16);
};

/**
 * Chat threads in memory. Backend events are queued and applied once per frame (one render per frame,
 * not per token); user actions apply at once.
 */
export class ChatStore {
  private threads = new Map<string, Thread>();
  private order: string[] = [];
  private queue: { id: string; action: ChatAction }[] = [];
  private listeners = new Set<() => void>();
  private scheduled = false;
  private snap: Thread[] = [];
  private n = 0;
  /** Chats whose old process is still being closed. */
  private closing = new Map<string, Promise<void>>();
  /** Monotonic per-thread generation, bumped on create/configure/close to fence late async completions. */
  private gen = new Map<string, number>();
  private nextGen = 0;
  private sendSeq = 0;
  private activeSend = new Map<string, { seq: number; gen: number; interrupted: boolean }>();
  private starting = new Set<string>();
  private lateCloseResolve = new Map<string, { gen: number; resolve: () => void }>();

  constructor(private backend: ChatBackend, private now: () => number = Date.now, private mirror: MirrorBackend | null = null) {}

  private isMirror(id: string): boolean {
    return !!this.threads.get(id)?.meta.mirror;
  }

  /** Starts following the terminal conversation of a mirror thread (history first, then live). */
  async attach(id: string): Promise<void> {
    const t = this.threads.get(id);
    if (!t || !t.meta.mirror || t.meta.started || !this.mirror) return;
    this.patch(id, { started: true });
    try {
      await this.mirror.open(id);
    } catch (e) {
      this.patch(id, { started: false });
      this.enqueue(id, { type: "failed", message: String(e), at: this.now() });
      this.flush();
    }
  }

  private isCurrent(id: string, g: number): boolean {
    return this.threads.has(id) && this.gen.get(id) === g;
  }

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getSnapshot = (): Thread[] => this.snap;
  get = (id: string): Thread | undefined => this.threads.get(id);

  private publish() {
    this.snap = this.order.map((id) => this.threads.get(id)!).filter(Boolean);
    this.listeners.forEach((l) => l());
  }

  /** Applies queued events now (also what the frame callback runs). */
  flush = () => {
    this.scheduled = false;
    if (!this.queue.length) return;
    const batch = this.queue;
    this.queue = [];
    for (const { id, action } of batch) {
      const t = this.threads.get(id);
      if (t) this.threads.set(id, { ...t, chat: chatReducer(t.chat, action) });
    }
    this.publish();
  };

  private enqueue(id: string, action: ChatAction) {
    this.queue.push({ id, action });
    if (!this.scheduled) {
      this.scheduled = true;
      schedule(this.flush);
    }
  }

  /** Feed for the `chat://event` stream. */
  handleEvent = (e: ChatEvent) => {
    // No process runs for a thread that is not started: the event is a late one of a closed process.
    if (this.threads.get(e.chatId)?.meta.started === false) return;
    this.enqueue(e.chatId, { type: "event", event: e, at: this.now() });
  };

  create(o: CreateOptions): string {
    const id = o.id ?? `chat-${this.now().toString(36)}-${++this.n}`;
    const meta: ThreadMeta = {
      id,
      title: o.title ?? "",
      modelIdx: o.modelIdx ?? DEFAULT_CHAT.modelIdx,
      effort: o.effort ?? DEFAULT_CHAT.effort,
      perm: o.perm ?? DEFAULT_CHAT.perm,
      // An unscoped Read chat asks Rust for a private directory. In particular
      // the legacy call adapter supplies home here when there is no project.
      cwd: o.projectPath === null && o.perm === "read" ? "" : o.cwd,
      projectPath: o.projectPath,
      projectName: o.projectName,
      started: false,
      createdAt: this.now(),
      tile: o.tile ?? null,
      mirror: !!o.mirror && !!this.mirror,
    };
    this.gen.set(id, ++this.nextGen);
    this.threads.set(id, { meta, chat: { ...emptyChat(), sessionId: o.sessionId ?? null } });
    this.order = [id, ...this.order];
    this.publish();
    return id;
  }

  /** Inserts a ready thread (browser fixtures). */
  seed(meta: ThreadMeta, chat: ChatState) {
    this.gen.set(meta.id, ++this.nextGen);
    this.threads.set(meta.id, { meta, chat });
    this.order = [...this.order, meta.id];
    this.publish();
  }

  private patch(id: string, p: Partial<ThreadMeta>) {
    const t = this.threads.get(id);
    if (!t) return;
    this.threads.set(id, { ...t, meta: { ...t.meta, ...p } });
    this.publish();
  }

  rename(id: string, title: string) {
    this.patch(id, { title });
  }

  /**
   * Changes model / effort / permission. A running agent process keeps its flags, so it is closed and the next
   * message starts a new process that resumes the same agent session (`send` waits for the close). A session
   * cannot move to another agent or folder: then the next message starts a fresh one. Not while a turn runs
   * (closing would kill it, and its late events would bring back the old session): returns false then.
   */
  configure(id: string, p: Partial<Pick<ThreadMeta, "modelIdx" | "effort" | "perm" | "cwd" | "projectPath" | "projectName">>): boolean {
    this.flush();
    const t = this.threads.get(id);
    if (!t) return true;
    const changed = (Object.keys(p) as (keyof typeof p)[]).some((k) => t.meta[k] !== p[k]);
    if (!changed) return true;
    // The terminal agent keeps its own model and permissions (/model, Shift+Tab there).
    if (t.meta.mirror) return true;
    if (t.chat.busy) return false;
    if (t.meta.started) {
      this.gen.set(id, ++this.nextGen);
      const closing: Promise<void> = this.backend
        .close(id)
        .catch(() => {})
        .then(() => {
          if (this.closing.get(id) === closing) this.closing.delete(id);
        });
      this.closing.set(id, closing);
    }
    const sameAgent = CHAT_MODELS[p.modelIdx ?? t.meta.modelIdx].agent === CHAT_MODELS[t.meta.modelIdx].agent;
    const sameFolder = (p.cwd ?? t.meta.cwd) === t.meta.cwd;
    this.patch(id, { ...p, started: false });
    if (!(sameAgent && sameFolder)) {
      const now = this.threads.get(id)!;
      this.threads.set(id, { ...now, chat: { ...now.chat, sessionId: null } });
    }
    return true;
  }

  async send(id: string, text: string, attachments: ChatAttachment[] = []): Promise<void> {
    this.flush();
    // Live and held-Fn screenshots both come from Desk's capture directory.
    // A changed model or permission must not expose a screenshot to tools.
    if (attachments.some((path) => typeof path === "string" && /[\\/]live[\\/]live-\d+\.png$/.test(path))) {
      this.configure(id, { perm: "read", cwd: "", projectPath: null, projectName: "" });
    }
    const t = this.threads.get(id);
    if (t?.meta.mirror && this.mirror) {
      // Typed into the terminal: Claude queues it when a turn runs, like a message typed there.
      const at = this.now();
      const paths = attachments.map((a) => typeof a === "string" ? a : a.path);
      this.threads.set(id, { ...t, chat: chatReducer(t.chat, { type: "user_send", id: `u${at}-${++this.n}`, text, attachments: paths, at }) });
      this.publish();
      try {
        await this.mirror.send(id, text, paths);
      } catch (e) {
        this.enqueue(id, { type: "failed", message: String(e), at: this.now() });
        this.flush();
      }
      return;
    }
    if (!t || t.chat.busy) return;
    const g = this.gen.get(id) ?? 0;
    const mySend = { seq: ++this.sendSeq, gen: g, interrupted: false };
    this.activeSend.set(id, mySend);
    this.flush();
    const at = this.now();
    const paths = attachments.map((a) => typeof a === "string" ? a : a.path);
    this.threads.set(id, { ...t, meta: { ...t.meta, title: t.meta.title || (text || paths[0] || "").slice(0, 52) }, chat: chatReducer(t.chat, { type: "user_send", id: `u${at}-${++this.n}`, text, attachments: paths, at }) });
    this.publish();
    const finishInterrupted = () => {
      if (this.isCurrent(id, g)) {
        this.enqueue(id, { type: "event", event: { chatId: id, type: "turn_end", sessionId: null, interrupted: true }, at: this.now() });
        this.flush();
      }
    };
    try {
      await this.closing.get(id); // the previous process must be gone before the next one resumes its session
      if (!this.isCurrent(id, g)) return;
      if (mySend.interrupted) {
        finishInterrupted();
        return;
      }
      const cur = this.threads.get(id);
      if (!cur) return;
      const m = CHAT_MODELS[cur.meta.modelIdx];
      if (!cur.meta.started) {
        this.starting.add(id);
        try {
          await this.backend.start(id, m.agent, cur.meta.cwd, m.id, effortArg(m.agent, cur.meta.effort), cur.meta.perm, cur.chat.sessionId);
        } finally {
          this.starting.delete(id);
        }
        if (!this.isCurrent(id, g)) {
          // Stopped/closed while the first startup was pending: close the late backend process and never send.
          await this.backend.close(id).catch(() => {});
          return;
        }
        this.patch(id, { started: true });
        if (mySend.interrupted) {
          finishInterrupted();
          return;
        }
      }
      if (!this.isCurrent(id, g)) return;
      if (mySend.interrupted) {
        finishInterrupted();
        return;
      }
      await this.backend.send(id, text, attachments);
    } catch (e) {
      if (this.isCurrent(id, g)) {
        this.enqueue(id, { type: "failed", message: String(e), at: this.now() });
        this.flush();
      }
    } finally {
      if (this.activeSend.get(id) === mySend) this.activeSend.delete(id);
      const pending = this.lateCloseResolve.get(id);
      if (pending && pending.gen === g) {
        this.lateCloseResolve.delete(id);
        pending.resolve();
      }
    }
  }

  async interrupt(id: string): Promise<void> {
    if (this.isMirror(id) && this.mirror) {
      await this.mirror.interrupt(id).catch((e) => this.handleEvent({ chatId: id, type: "error", message: String(e) }));
      return;
    }
    const g = this.gen.get(id) ?? 0;
    const active = this.activeSend.get(id);
    if (active && active.gen === g) active.interrupted = true;
    try {
      await this.backend.interrupt(id);
    } catch (e) {
      if (this.isCurrent(id, g)) {
        this.enqueue(id, { type: "failed", message: String(e), at: this.now() });
        this.flush();
      }
    }
  }

  private answering = new Set<string>();

  async answer(id: string, requestId: string, allow: boolean, always = false): Promise<void> {
    await this.answerPending(id, requestId, allow, always);
  }

  /** Match the rendered request after flushing any cancellations. A rejected
   * reply never ends the agent turn or clears another request. */
  async answerPending(id: string, requestId: string, allow: boolean, always = false): Promise<boolean> {
    this.flush();
    const key = JSON.stringify([id, requestId]);
    const pending = this.threads.get(id)?.chat.pending;
    if (!pending || pending.id !== requestId || this.answering.has(key)) return false;
    this.answering.add(key);
    try {
      if (this.isMirror(id) && this.mirror) await this.mirror.answer(id, requestId, allow);
      else await this.backend.answer(id, requestId, allow, always);
      this.enqueue(id, { type: "permission_answered", id: requestId, allow });
      return true;
    } catch (e) {
      this.flush();
      if (this.threads.get(id)?.chat.pending === pending) {
        const event: ChatEvent = /expired|unknown permission request/i.test(String(e))
          ? { chatId: id, type: "permission_cancelled", id: requestId }
          : { chatId: id, type: "error", message: String(e) };
        this.handleEvent(event);
      }
      return false;
    } finally {
      this.answering.delete(key);
      this.flush();
    }
  }

  async close(id: string): Promise<void> {
    if (!this.threads.has(id)) return;
    const prevGen = this.gen.get(id) ?? 0;
    const started = this.threads.get(id)!.meta.started;
    if (this.threads.get(id)!.meta.mirror && this.mirror) {
      this.gen.set(id, ++this.nextGen);
      this.threads.delete(id);
      this.order = this.order.filter((x) => x !== id);
      this.publish();
      if (started) await this.mirror.close(id).catch(() => {});
      return;
    }
    const wasStarting = this.starting.has(id);
    this.gen.set(id, ++this.nextGen);
    const active = this.activeSend.get(id);
    if (active) active.interrupted = true;
    this.threads.delete(id);
    this.order = this.order.filter((x) => x !== id);
    this.publish();
    if (started) {
      const closing: Promise<void> = this.backend
        .close(id)
        .catch(() => {})
        .then(() => {
          if (this.closing.get(id) === closing) this.closing.delete(id);
        });
      this.closing.set(id, closing);
      await closing;
    } else if (wasStarting) {
      // Do not block close() on a pending start: send() closes the late process
      // once start resolves, and any new thread reusing this id waits for it.
      const prev = this.lateCloseResolve.get(id);
      if (prev) prev.resolve();
      const closing: Promise<void> = new Promise<void>((resolve) => {
        this.lateCloseResolve.set(id, { gen: prevGen, resolve });
      }).then(() => {
        if (this.closing.get(id) === closing) this.closing.delete(id);
      });
      this.closing.set(id, closing);
    }
  }
}
