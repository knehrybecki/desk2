// The Ekran na żywo session: capture -> ask the agent -> validate -> (consent) -> execute -> repeat.
// Everything outside (screen commands, the chat with the agent, timers) is injected, so the loop is testable.
import type { ScreenActivity, ScreenCapture } from "@desk2/protocol";
import {
  actionNote,
  buildStepPrompt,
  consentText,
  type LiveAction,
  type LiveHistoryEntry,
  MAX_SESSION_ACTIONS,
  needsConsent,
  parseReply,
  tookOver,
} from "./screenLive";

export interface LiveTarget {
  app: string;
  window: string;
}

export interface LiveConsent {
  text: string;
  frame: string;
  display: string;
  target?: string;
}

export interface LiveDeps {
  capture(): Promise<ScreenCapture>;
  /** Runs click, move, type or key on the Mac (labels never get here). Takes screenshot pixels, not points. */
  exec(action: LiveAction, shot: ScreenCapture, shouldProceed?: () => boolean): Promise<void>;
  activity(): Promise<ScreenActivity>;
  /** Optional check of the frontmost app/window to bind approvals and detect focus changes. */
  target?(): Promise<LiveTarget | null>;
  /** Sends the prompt with the screenshot to the agent chat; resolves with the text of its answer. */
  ask(prompt: string, imagePath: string, shouldProceed?: () => boolean): Promise<string>;
  /** Stops the agent's running turn. */
  interrupt(): void;
  /** Esc Esc guard on or off. */
  guard(on: boolean): Promise<void>;
  /** Calls fn every ms until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  now(): number;
  /** Time for the screen to settle after an action. */
  settle(): Promise<void>;
  /** Saves a finished session. */
  save(entry: LiveHistoryEntry): void;
}

export interface LiveOptions {
  model: string;
  /** Pytaj przed kliknięciem i wpisaniem. */
  ask: boolean;
  /** Pause when the person moves the mouse or presses a key. */
  takeover: boolean;
  /** Show labels the agent draws. */
  draw: boolean;
}

export type StopReason = "user" | "esc" | "locked" | "limit" | "error";

export interface LiveLine { who: string; text: string; cls: "ln-u" | "ln-a" }

export interface LiveState {
  phase: "idle" | "running" | "paused";
  /** What Desk is doing right now. */
  status: "idle" | "listening" | "looking" | "thinking" | "acting";
  shot: ScreenCapture | null;
  /** Labels on the screenshot, in percent of it. */
  labels: { x: number; y: number; text: string }[];
  cursor: { x: number; y: number } | null;
  consent: LiveConsent | null;
  lines: LiveLine[];
  steps: number;
  actions: number;
  stopReason: StopReason | null;
  error: string | null;
  options: LiveOptions;
  trusted: boolean;
}

const DEFAULT_OPTIONS: LiveOptions = { model: "", ask: true, takeover: true, draw: true };

export const IDLE_STATE: LiveState = {
  phase: "idle",
  status: "idle",
  shot: null,
  labels: [],
  cursor: null,
  consent: null,
  lines: [],
  steps: 0,
  actions: 0,
  stopReason: null,
  error: null,
  options: DEFAULT_OPTIONS,
  trusted: false,
};

const POLL_MS = 400;
/** Consecutive steps without an executed action before the session waits for the person. */
const MAX_IDLE_STEPS = 4;
const MAX_BAD_REPLIES = 3;

const formatTarget = (t: LiveTarget | null): string | undefined =>
  t ? (t.window ? `${t.app} · ${t.window}` : t.app) : undefined;
const sameTarget = (a: LiveTarget | null, b: LiveTarget | null): boolean =>
  a?.app === b?.app && a?.window === b?.window;

class Stopped extends Error {}

export class LiveSession {
  private state: LiveState = IDLE_STATE;
  private listeners = new Set<() => void>();
  private opts: LiveOptions = { ...DEFAULT_OPTIONS };
  private runId = 0;
  private startedAt = 0;
  private pending: string | null = null;
  private wake: (() => void) | null = null;
  private resumeWake: (() => void) | null = null;
  private consentWake: ((v: "allow" | "always" | "deny" | "cancel") => void) | null = null;
  private trusted = false;
  private epoch = 0;
  private expected: { x: number; y: number } | null = null;
  private lastActionAt = 0;
  private stopPoll: (() => void) | null = null;
  private title = "";
  private log: string[] = [];

  constructor(private deps: LiveDeps) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getState = (): LiveState => this.state;
  get active(): boolean {
    return this.state.phase !== "idle";
  }

  private set(p: Partial<LiveState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }
  private line(who: string, text: string, cls: LiveLine["cls"]) {
    if (text) this.set({ lines: [...this.state.lines, { who, text, cls }] });
  }
  private syncPoll() {
    if (this.active && this.opts.takeover) {
      if (!this.stopPoll) {
        this.expected = null;
        this.lastActionAt = this.deps.now();
        this.stopPoll = this.deps.every(POLL_MS, () => void this.checkTakeover());
      }
    } else if (this.stopPoll) {
      this.stopPoll();
      this.stopPoll = null;
    }
  }

  /** Updates effective session policy immediately; tightening Ask resets session trust and cancels in-flight actions. */
  updateOptions(patch: Partial<Pick<LiveOptions, "ask" | "takeover" | "draw">>): void {
    const prevAsk = this.opts.ask;
    this.opts = { ...this.opts, ...patch };
    if (patch.ask === true) {
      this.trusted = false;
      if (this.active) {
        this.epoch++;
        this.consentWake?.("cancel");
      }
    } else if (patch.ask === false && prevAsk && this.active) {
      this.epoch++;
      this.consentWake?.("cancel");
    }
    if (patch.takeover !== undefined && this.active) {
      this.syncPoll();
    }
    this.set({ options: { ...this.opts }, trusted: this.trusted, ...(patch.ask !== undefined && this.active ? { consent: null, cursor: null } : {}) });
  }

  /** Starts a session. The agent only starts working with the first thing the person says. */
  async start(opts: LiveOptions): Promise<void> {
    if (this.active) return;
    this.opts = { ...opts };
    const id = ++this.runId;
    this.startedAt = this.deps.now();
    this.pending = null;
    this.trusted = false;
    this.epoch = 0;
    this.expected = null;
    this.lastActionAt = this.startedAt;
    this.title = "";
    this.log = [];
    this.state = { ...IDLE_STATE, phase: "running", status: "listening", options: { ...this.opts }, trusted: false };
    this.listeners.forEach((l) => l());
    try {
      await this.deps.guard(true);
    } catch (e) {
      // Esc Esc unavailable: the Stop button still works; tell the person.
      this.set({ error: String(e) });
    }
    if (this.runId !== id || !this.active) return;
    this.syncPoll();
    void this.loop(id);
  }

  /** What the person said (voice final or typed). */
  say(text: string) {
    const t = text.trim();
    if (!t || !this.active) return;
    this.pending = this.pending ? `${this.pending} ${t}` : t;
    this.wake?.();
  }

  stop(reason: StopReason = "user") {
    if (!this.active) return;
    this.runId++;
    this.epoch++;
    this.trusted = false;
    this.stopPoll?.();
    this.stopPoll = null;
    this.wake?.();
    this.resumeWake?.();
    this.consentWake?.("cancel");
    this.deps.interrupt();
    void this.deps.guard(false).catch(() => {});
    const s = this.state;
    if (s.steps > 0 || s.actions > 0 || this.title) {
      this.deps.save({
        id: `live-${this.startedAt}`,
        title: this.title || "Sesja na żywo",
        startedAt: this.startedAt,
        durationMs: this.deps.now() - this.startedAt,
        model: this.opts.model,
        steps: s.steps,
        actions: s.actions,
        log: this.log,
      });
    }
    this.state = {
      ...IDLE_STATE,
      shot: null,
      lines: s.lines,
      steps: s.steps,
      actions: s.actions,
      stopReason: reason,
      error: reason === "error" ? s.error : null,
      options: { ...this.opts },
      trusted: false,
    };
    this.listeners.forEach((l) => l());
  }

  pause() {
    if (this.state.phase !== "running") return;
    this.epoch++;
    this.consentWake?.("cancel");
    this.set({ phase: "paused", consent: null, cursor: null });
  }

  resume() {
    if (this.state.phase !== "paused") return;
    this.expected = null;
    this.lastActionAt = this.deps.now();
    this.set({ phase: "running" });
    this.resumeWake?.();
  }

  allow(always = false, frame?: string) {
    if (this.state.phase !== "running" || !this.consentWake) return;
    if (frame !== undefined && this.state.consent?.frame !== frame) return;
    if (always) {
      this.trusted = true;
      this.set({ trusted: true });
    }
    this.consentWake(always ? "always" : "allow");
  }
  deny(frame?: string) {
    if (this.state.phase !== "running" || !this.consentWake) return;
    if (frame !== undefined && this.state.consent?.frame !== frame) return;
    this.consentWake("deny");
  }

  /** One poll of the takeover watcher; public so the timer and tests call the same code. */
  async checkTakeover(expectedEpoch?: number): Promise<boolean> {
    if (this.state.phase !== "running" || !this.opts.takeover) return false;
    const id = this.runId;
    const epoch = expectedEpoch ?? this.epoch;
    if (this.epoch !== epoch) return true;
    try {
      const a = await this.deps.activity();
      if (!this.alive(id) || this.state.phase !== "running" || this.epoch !== epoch) return false;
      if (this.expected === null) this.expected = { x: a.x, y: a.y };
      if (tookOver(this.expected, a, (this.deps.now() - this.lastActionAt) / 1000)) {
        this.pause();
        return true;
      }
    } catch {
      /* no reading: do not pause on a failed poll */
    }
    return false;
  }

  // ── loop ──────────────────────────────────────────────────────────────

  private alive(id: number) {
    return this.runId === id && this.active;
  }

  private current(id: number, epoch: number) {
    return this.alive(id) && this.epoch === epoch && this.state.phase === "running";
  }

  private waitUtterance(id: number): Promise<string | null> {
    return new Promise((resolve) => {
      const check = () => {
        if (!this.alive(id)) return resolve(null);
        if (this.pending) {
          const t = this.pending;
          this.pending = null;
          this.wake = null;
          return resolve(t);
        }
      };
      this.wake = check;
      this.set({ status: "listening" });
      check();
    });
  }

  private async untilRunning(id: number): Promise<boolean> {
    while (this.alive(id) && this.state.phase === "paused") {
      await new Promise<void>((r) => (this.resumeWake = r));
    }
    return this.alive(id);
  }

  private consent(action: LiveAction, shot: ScreenCapture, target: LiveTarget | null): Promise<"allow" | "always" | "deny" | "cancel"> {
    // The person sees where the click will land (the cursor marker) next to the card, not only the agent's words.
    const marker = action.type === "click" ? { x: (action.x / shot.width) * 100, y: (action.y / shot.height) * 100 } : null;
    this.set({
      consent: {
        text: consentText(action),
        frame: shot.path,
        display: `${shot.screenWidth}x${shot.screenHeight}`,
        target: formatTarget(target),
      },
      cursor: marker,
    });
    return new Promise((resolve) => {
      this.consentWake = (v) => {
        this.consentWake = null;
        this.set({ consent: null, cursor: null });
        resolve(v);
      };
    });
  }

  private async loop(id: number) {
    let first = true;
    let continuing = false;
    let notes: string[] = [];
    let idleSteps = 0;
    let badReplies = 0;
    try {
      while (this.alive(id)) {
        let utterance: string | null = null;
        if (!continuing) {
          utterance = await this.waitUtterance(id);
          if (utterance === null) return;
          if (!this.title) this.title = utterance.slice(0, 52);
          this.line("Ty", utterance, "ln-u");
          idleSteps = 0;
        } else {
          utterance = this.pending;
          this.pending = null;
          if (utterance) this.line("Ty", utterance, "ln-u");
        }
        if (!(await this.untilRunning(id))) return;
        const epoch = this.epoch;
        if (!this.current(id, epoch)) {
          continuing = true;
          continue;
        }

        this.set({ status: "looking", labels: [], consent: null });
        const shot = await this.deps.capture();
        if (!this.alive(id)) return;
        if (!this.current(id, epoch)) {
          if (!(await this.untilRunning(id))) return;
          notes = ["Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu."];
          continuing = true;
          continue;
        }
        let shotTarget: LiveTarget | null = shot.targetApp
          ? { app: shot.targetApp, window: shot.targetWindow ?? "" }
          : null;
        if (shotTarget === null && this.deps.target) {
          shotTarget = await this.deps.target().catch(() => null);
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) {
            if (!(await this.untilRunning(id))) return;
            notes = ["Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu."];
            continuing = true;
            continue;
          }
        }
        this.set({ shot, cursor: null, status: "thinking" });
        if (!this.current(id, epoch)) {
          if (!(await this.untilRunning(id))) return;
          notes = ["Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu."];
          continuing = true;
          continue;
        }

        const reply = await this.deps.ask(
          buildStepPrompt({ first, utterance, notes }),
          shot.path,
          () => this.current(id, epoch),
        );
        if (!this.alive(id)) return;
        first = false;
        notes = [];
        this.set({ steps: this.state.steps + 1 });

        if (!this.current(id, epoch)) {
          // The person took over or policy changed while the agent was thinking: look again.
          if (!(await this.untilRunning(id))) return;
          notes = ["Użytkownik przejął sterowanie i je oddał. Ekran mógł się zmienić, poprzednia odpowiedź została odrzucona."];
          continuing = true;
          continue;
        }

        const parsed = parseReply(reply, shot);
        if (parsed.error) {
          if (++badReplies > MAX_BAD_REPLIES) throw new Error("Agent odpowiada w złym formacie (oczekiwany JSON).");
          notes = [`Odpowiedź nie była poprawnym obiektem JSON (${parsed.error}). Odpowiedz samym obiektem JSON z polami say, actions, done.`];
          continuing = true;
          continue;
        }
        badReplies = 0;
        this.line("Agent", parsed.say, "ln-a");
        notes.push(...parsed.rejected.map((r) => `odrzucono: ${r}`));

        let executed = 0;
        let interrupted = false;
        let needRecapture = false;
        for (let idx = 0; idx < parsed.actions.length; idx++) {
          const action = parsed.actions[idx];
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) {
            interrupted = true;
            break;
          }
          if (this.state.actions >= MAX_SESSION_ACTIONS) {
            this.fail(id, "limit");
            return;
          }
          if (needsConsent(action) && this.opts.ask && !this.trusted) {
            const verdict = await this.consent(action, shot, shotTarget);
            if (!this.alive(id)) return;
            if (!this.current(id, epoch) || verdict === "cancel") {
              interrupted = true;
              break;
            }
            if (verdict === "deny") {
              notes.push(`użytkownik odrzucił: ${consentText(action)}`);
              break;
            }
          }
          if (!(await this.untilRunning(id))) return;
          if (!this.current(id, epoch)) {
            interrupted = true;
            break;
          }
          if (await this.checkTakeover(epoch)) {
            interrupted = true;
            break;
          }
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) {
            interrupted = true;
            break;
          }
          if (shotTarget !== null && this.deps.target && needsConsent(action)) {
            const nowTarget = await this.deps.target().catch(() => null);
            if (!this.alive(id)) return;
            if (!this.current(id, epoch)) {
              interrupted = true;
              break;
            }
            if (!sameTarget(shotTarget, nowTarget)) {
              notes.push("Okno docelowe zmieniło się przed akcją. Wykonuję nowy zrzut ekranu.");
              needRecapture = true;
              break;
            }
          }
          const ran = await this.perform(id, epoch, action, shot, notes);
          if (!this.alive(id)) return;
          if (!ran) {
            interrupted = true;
            break;
          }
          executed++;
          if (needsConsent(action) && idx < parsed.actions.length - 1) {
            notes.push("Wykonano akcję mogącą zmienić ekran. Przed kolejną wykonuję nowy zrzut.");
            needRecapture = true;
            break;
          }
        }
        if (needRecapture && !interrupted && this.opts.takeover) {
          if (await this.checkTakeover(epoch)) interrupted = true;
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) interrupted = true;
        }
        if (interrupted) {
          if (!(await this.untilRunning(id))) return;
          notes.push("Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu.");
        }
        idleSteps = executed ? 0 : idleSteps + 1;
        continuing = (needRecapture || interrupted || (!parsed.done && notes.length + executed > 0)) && idleSteps < MAX_IDLE_STEPS;
        if (continuing && executed && this.current(id, epoch)) await this.deps.settle();
      }
    } catch (e) {
      if (e instanceof Stopped || !this.alive(id)) return;
      this.fail(id, "error", String(e instanceof Error ? e.message : e));
    }
  }

  private fail(id: number, reason: StopReason, message?: string) {
    if (!this.alive(id)) return;
    if (message) this.set({ error: message });
    this.stop(reason);
  }

  /** False when the session was paused or epoch changed before completing the action. */
  private async perform(id: number, epoch: number, action: LiveAction, shot: ScreenCapture, notes: string[]): Promise<boolean> {
    const pct = (p: { x: number; y: number }) => ({ x: (p.x / shot.width) * 100, y: (p.y / shot.height) * 100 });
    if (!this.alive(id)) throw new Stopped();
    if (!this.current(id, epoch)) return false;
    this.set({ status: "acting" });
    if (action.type === "label") {
      if (this.opts.draw) this.set({ labels: [...this.state.labels, { ...pct(action), text: action.text }] });
      else notes.push(`podpis pominięty (rysowanie wyłączone): „${action.text}”`);
    } else {
      // The last look before touching the Mac: nothing runs once stopped, paused, or superseded.
      if (!this.alive(id)) throw new Stopped();
      if (!this.current(id, epoch)) return false;
      await this.deps.exec(action, shot, () => this.current(id, epoch));
      // Stop + Start while the action was running: this run is over, it must not write into the new session.
      if (!this.alive(id)) throw new Stopped();
      const stillCurrent = this.current(id, epoch);
      if (stillCurrent && (action.type === "click" || action.type === "move")) {
        this.set({ cursor: pct(action) });
      }
      if (stillCurrent) {
        try {
          const a = await this.deps.activity();
          if (!this.alive(id)) throw new Stopped();
          if (this.current(id, epoch)) {
            this.expected = { x: a.x, y: a.y };
            this.lastActionAt = this.deps.now();
          }
        } catch (e) {
          if (e instanceof Stopped) throw e;
          if (this.current(id, epoch)) this.expected = null;
        }
      }
      notes.push(actionNote(action));
      this.log.push(actionNote(action));
      this.set({ actions: this.state.actions + 1 });
      return stillCurrent;
    }
    notes.push(actionNote(action));
    this.log.push(actionNote(action));
    this.set({ actions: this.state.actions + 1 });
    return true;
  }
}
