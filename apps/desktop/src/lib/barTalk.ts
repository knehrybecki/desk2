// Claude's own spoken conversation, led in the bar over the system. No DOM, no Tauri.
import { nextCaption } from "./liveStage";

export interface BarTalkState {
  mode: "thinking" | "listening" | "speaking" | "muted";
  stage?: string;
  /** What was said last; the words of the other side are gone by then. */
  you: string;
  claude: string;
}

export interface BarTalkDeps {
  /** Claude is the agent for conversations. */
  chosen(): boolean;
  start(): Promise<void>;
  stop(): void;
  say(text: string): void;
  /** The bar shows the conversation, so Desk's window does not have to. */
  shown(on: boolean): void;
}

export class BarTalk {
  private state: BarTalkState | null = null;
  private listeners = new Set<() => void>();
  private onFail: (reason?: string, setup?: boolean) => void = () => {};
  /** It has not listened yet. */
  private starting = false;
  /** Desk has one such conversation at a time, and this one is not the bar's. */
  private elsewhere = false;
  private turn = 0;

  constructor(private deps: BarTalkDeps) {}

  getState = (): BarTalkState | null => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  get available(): boolean {
    return !this.elsewhere && this.deps.chosen();
  }

  /** There is nothing to interrupt yet. */
  get connecting(): boolean {
    return !!this.state && this.starting;
  }

  /** `onFail`: there will be no conversation. `reason`: why it failed; `setup`: true when Claude waits for the person first. */
  open(onFail: (reason?: string, setup?: boolean) => void): void {
    if (this.state) return;
    this.onFail = onFail;
    this.starting = true;
    const turn = ++this.turn;
    this.deps.shown(true);
    this.set({ mode: "thinking", you: "", claude: "" });
    void this.deps.start().then(
      // Closed in the meantime: the order to stop may have come before there was anything to stop.
      () => turn !== this.turn && !this.state && this.deps.stop(),
      (err) => turn === this.turn && this.lost(err instanceof Error ? err.message : err ? String(err) : undefined, false),
    );
  }

  close(): void {
    if (!this.state) return;
    this.turn++;
    this.deps.stop();
    this.deps.shown(false);
    this.set(null);
  }

  say(text: string): void {
    this.deps.say(text);
  }

  handle(ev: { kind?: string; mode?: string; text?: string; setup?: boolean }): void {
    if (!this.state) {
      if (ev.kind === "start") this.elsewhere = true;
      else if (ev.kind === "stop" || ev.kind === "fallback") this.elsewhere = false;
      return;
    }
    if (ev.kind === "fallback") return this.lost(ev.text, Boolean(ev.setup));
    if (ev.kind === "stop") {
      this.turn++;
      this.deps.shown(false);
      return this.set(null);
    }
    if (ev.kind === "blind") return this.set({ ...this.state, claude: ev.text ?? "" });
    const mode = ev.mode === "listening" || ev.mode === "speaking" || ev.mode === "muted" ? ev.mode : "thinking";
    if (mode !== "thinking") this.starting = false;
    const said = nextCaption(null, ev);
    const stage = this.starting && !said ? ev.text : undefined;
    this.set({ ...this.state, mode, stage, ...(said && { you: said.role === "u" ? said.text : "", claude: said.role === "a" ? said.text : "" }) });
  }

  private lost(reason?: string, setup = false) {
    this.turn++;
    this.deps.shown(false);
    this.set(null);
    this.onFail(reason, setup);
  }

  private set(next: BarTalkState | null) {
    this.state = next;
    this.listeners.forEach((fn) => fn());
  }
}
