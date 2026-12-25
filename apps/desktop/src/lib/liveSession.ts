// The Ekran na żywo session: capture -> ask the agent -> validate -> (consent) -> execute -> repeat.
// Everything outside (screen commands, the chat with the agent, timers) is injected, so the loop is testable.
import type { ScreenActivity, ScreenCapture } from "@desk2/protocol";
import { parseQuick, type QuickIntent } from "./quickCommands";
import type { QuickPlan, QuickReport } from "./quickBar";
import {
  actionNote,
  buildStepPrompt,
  consentText,
  type LiveAction,
  type LiveHistoryEntry,
  MAX_SESSION_ACTIONS,
  needsConsent,
  oneLine,
  parseReply,
  type ScreenLook,
  toPicturePoint,
  tookOver,
  usableLook,
} from "./screenLive";

export interface LiveTarget {
  app: string;
  window: string;
  /** The window's own number; a title may change on its own (a spinner, a counter). */
  id?: number | null;
}

export interface LiveConsent {
  action: LiveAction;
  text: string;
  frame: string;
  display: string;
  /** The window that gets it, its names ready to show; null when nobody can tell. */
  target: LiveTarget | null;
  /** Set when Desk asks about it in every mode; then there is no "do not ask again". */
  risk?: LiveRisk | null;
}

/** Why a step is asked about whatever the person has chosen (`judge::Kind` in the core). */
export interface LiveRisk {
  kind: "send" | "publish" | "buy" | "delete" | "other" | "unnamed";
  /** The name the program gives what it presses; empty when it gives none. */
  label: string;
  /** What the window says that made a plain "OK" risky; otherwise empty. */
  about: string;
  /** A mark of the window with its texts, to compare after a yes; empty or absent when nobody can compare. */
  seen?: string;
}

/** Whether Esc Esc is watched: not at all, while Desk waits for a task, or while it works on one. */
export type LiveGuard = "off" | "listening" | "working";

export interface LiveDeps {
  capture(): Promise<ScreenCapture>;
  /**
   * Runs click, move, type, key or open on the Mac (labels never get here). Takes screenshot pixels, not points.
   * `agreed`: the window that the person has just allowed it for; null when nobody was asked or can tell.
   */
  exec(action: LiveAction, shot: ScreenCapture, shouldProceed?: () => boolean, agreed?: LiveTarget | null): Promise<void>;
  activity(): Promise<ScreenActivity>;
  /** Optional check of the frontmost app/window to bind approvals and detect focus changes. */
  target?(): Promise<LiveTarget | null>;
  /** The window that a click at this place goes to: it need not be the one in front. */
  under?(click: Extract<LiveAction, { type: "click" }>, shot: ScreenCapture): Promise<LiveTarget | null>;
  /**
   * Whether this click, key or text may send, publish, buy or delete something, told by the core from what is on the
   * screen; null for an ordinary step. Without it, or when it fails, nothing is taken to be risky or ordinary by the
   * agent's word: a failure counts as "nobody can tell".
   */
  risk?(action: LiveAction, shot: ScreenCapture): Promise<LiveRisk | null>;
  /**
   * The core's short commands (`screen_quick_plan` and `screen_quick_run`), which take no screenshot and no agent.
   * `plan` gives null when an agent has to look; a plan is run once, and asked about first when it says so.
   */
  rules?: {
    plan(intent: QuickIntent): Promise<QuickPlan | { refused: string } | null>;
    run(id: number): Promise<QuickReport>;
  };
  /** The front window as a list, to send in place of the screenshot; null when there is none. */
  look?(): Promise<ScreenLook | null>;
  /** Looks for the exact place of the agent's click on the screenshot; null when it finds nothing better. */
  aim?(click: Extract<LiveAction, { type: "click" }>, shot: ScreenCapture): Promise<{ x: number; y: number } | null>;
  /** Sends the prompt, with the screenshot unless `imagePath` is null, to the agent chat; resolves with its answer. */
  ask(prompt: string, imagePath: string | null, shouldProceed?: () => boolean): Promise<string>;
  /** Stops the agent's running turn. */
  interrupt(): void;
  /**
   * Sets the Esc Esc guard. "working" lifts an earlier stop, because the person has just given a task, and may
   * take Escape away from other applications.
   */
  guard(mode: LiveGuard): Promise<void>;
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
  /** Nothing is asked, in any session: the setting "Działaj bez pytania". */
  free?: boolean;
  /** Clicks run at once; Desk asks only before it types, presses a key or opens an application. */
  freeClicks?: boolean;
  /** Only shows what it would do. */
  preview?: boolean;
}

export type StopReason = "user" | "esc" | "locked" | "limit" | "error";

export interface LiveLine { who: string; text: string; cls: "ln-u" | "ln-a" }

/** How the last task ended. */
export interface LiveOutcome {
  /** The agent's last words. */
  say: string;
  /** Actions carried out for it, not counting labels and moves of the pointer. */
  acted: number;
  /** The last thing Desk asked about was refused. */
  denied: boolean;
  /** The agent said it had finished; false when it only ran out of ideas. */
  done: boolean;
}

export interface LiveState {
  phase: "idle" | "running" | "paused";
  /** What Desk is doing right now; "connecting" is the first question of a session, "thinking" the later ones. */
  status: "idle" | "listening" | "looking" | "connecting" | "thinking" | "acting";
  shot: ScreenCapture | null;
  /** Labels on the screenshot, in percent of it. */
  labels: { x: number; y: number; text: string }[];
  cursor: { x: number; y: number } | null;
  consent: LiveConsent | null;
  /** The action running at the moment. */
  doing: LiveAction | null;
  /** Set while the session waits after a task, until the next one. */
  outcome: LiveOutcome | null;
  lines: LiveLine[];
  steps: number;
  actions: number;
  stopReason: StopReason | null;
  error: string | null;
  /** The error is macOS not letting Desk work: a permission is missing. */
  blocked: boolean;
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
  doing: null,
  outcome: null,
  lines: [],
  steps: 0,
  actions: 0,
  stopReason: null,
  error: null,
  blocked: false,
  options: DEFAULT_OPTIONS,
  trusted: false,
};

const POLL_MS = 400;
/** Consecutive steps without an executed action before the session waits for the person. */
const MAX_IDLE_STEPS = 4;
const MAX_BAD_REPLIES = 3;
/** Actions in a row the Mac refused before the session gives up. */
const MAX_REFUSALS = 2;
/** Of the name of a window: a web page writes it, and it stands in the question. */
const MAX_NAME_CHARS = 80;

/** How long a yes to a risky step holds. */
const SURE_MS = 30_000;

/** Null when a yes to a risky step still holds; otherwise what the agent is told, and nothing is done. */
function spoiled(asked: LiveRisk, now: LiveRisk | null, waited: number): string | null {
  if (!asked.seen) return "Desk nie widzi całego okna, więc nie wykona tego po zgodzie. Nie ponawiaj: poproś użytkownika, żeby zrobił to sam.";
  if (waited > SURE_MS) return "Od pytania o zgodę minęło za dużo czasu. Nic nie wykonano. Wykonuję nowy zrzut ekranu.";
  if (now?.seen !== asked.seen || now.kind !== asked.kind || now.label !== asked.label || now.about !== asked.about) {
    return "Okno zmieniło się od pytania o zgodę. Nic nie wykonano. Wykonuję nowy zrzut ekranu.";
  }
  return null;
}

const sameTarget = (a: LiveTarget | null, b: LiveTarget | null): boolean =>
  a?.id != null && b?.id != null ? a.id === b.id : a?.app === b?.app && a?.window === b?.window;
const message = (e: unknown): string => String(e instanceof Error ? e.message : e);

class Stopped extends Error {}

/** Nothing can be done on the Mac until the person changes something, for example gives a permission. */
export class LiveBlocked extends Error {}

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
  private refusals = 0;
  private guarded: LiveGuard = "off";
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
  /** From here on: what the person did before (typing the task, pressing a button) is not a takeover. */
  private handsOff() {
    this.expected = null;
    this.lastActionAt = this.deps.now();
  }
  /** The guard of the work that goes on after a pause. */
  private watched: Promise<void> = Promise.resolve();
  private async watch(mode: LiveGuard): Promise<void> {
    if (mode === this.guarded && mode !== "working") return;
    this.guarded = mode;
    const id = this.runId;
    try {
      await this.deps.guard(mode);
    } catch (e) {
      // Esc Esc unavailable: the Stop button still works, and the Mac refuses to be touched. Tell the person.
      if (this.alive(id)) this.set({ error: message(e) });
    }
  }
  private syncPoll() {
    if (this.active && this.opts.takeover) {
      if (!this.stopPoll) {
        this.handsOff();
        this.stopPoll = this.deps.every(POLL_MS, () => void this.checkTakeover());
      }
    } else if (this.stopPoll) {
      this.stopPoll();
      this.stopPoll = null;
    }
  }

  /** Updates effective session policy immediately; tightening Ask resets session trust and cancels in-flight actions. */
  updateOptions(patch: Partial<Omit<LiveOptions, "model">>): void {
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
    this.syncPoll();
    void this.loop(id);
  }

  /** What the person said (voice final or typed). */
  say(text: string) {
    const t = text.trim();
    if (!t || !this.active) return;
    this.pending = this.pending ? `${this.pending} ${t}` : t;
    if (this.state.status === "listening") this.set({ status: "looking", outcome: null });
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
    void this.watch("off");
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
    // "Do not ask" holds for one session: the next one asks unless the person says so again.
    this.opts.ask = true;
    this.state = {
      ...IDLE_STATE,
      shot: null,
      lines: s.lines,
      steps: s.steps,
      actions: s.actions,
      stopReason: reason,
      error: reason === "error" ? s.error : null,
      blocked: s.blocked,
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
    void this.watch("listening");
  }

  resume() {
    if (this.state.phase !== "paused") return;
    this.handsOff();
    if (this.state.status !== "listening") this.watched = this.watch("working");
    this.set({ phase: "running" });
    this.resumeWake?.();
  }

  allow(always = false, frame?: string) {
    if (this.state.phase !== "running" || !this.consentWake) return;
    if (frame !== undefined && this.state.consent?.frame !== frame) return;
    // A question about something risky is answered for this step only.
    always &&= !this.state.consent?.risk;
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

  /**
   * One poll of the takeover watcher; public so the timer and tests call the same code. It matters only while
   * Desk acts without asking: an action that waits for the person's consent cannot surprise them, and they have
   * to move the mouse to give it. The timer (no epoch) looks only between Desk's own movements, because a click
   * carries the pointer along.
   */
  async checkTakeover(expectedEpoch?: number): Promise<boolean> {
    if (this.state.phase !== "running" || !this.opts.takeover || (this.asks("click") && !this.opts.preview)) return false;
    const waiting = this.state.status === "looking" || this.state.status === "connecting" || this.state.status === "thinking";
    if (expectedEpoch === undefined && !waiting) return false;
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

  private asks(type: LiveAction["type"]): boolean {
    return this.opts.ask && !this.opts.free && !this.trusted && !this.opts.preview && !(this.opts.freeClicks && type === "click");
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
      if (!this.pending) {
        this.set({ status: "listening" });
        void this.watch("listening");
      }
      check();
    });
  }

  private async untilRunning(id: number): Promise<boolean> {
    while (this.alive(id) && this.state.phase === "paused") {
      await new Promise<void>((r) => (this.resumeWake = r));
      // Only from then on Esc Esc can stop it, and the core lets it act.
      await this.watched;
    }
    return this.alive(id);
  }

  /** The window that gets this action: for a click the one at its place, for anything else the one in front. */
  private async receiver(action: LiveAction, shot: ScreenCapture, front: LiveTarget | null): Promise<LiveTarget | null> {
    return action.type === "click" && this.deps.under ? this.deps.under(action, shot).catch(() => null) : front;
  }

  /**
   * What the core can do by itself. "agent": not such a command, or nothing was done and an agent may try. After a
   * step whose end nobody knows there is no second try.
   */
  private async command(
    id: number, epoch: number, text: string, task: { say: string; acted: number; denied: boolean }, notes: string[],
  ): Promise<"done" | "agent" | "interrupted"> {
    const rules = this.deps.rules;
    const command = rules && parseQuick(text);
    if (!rules || command?.kind !== "do") return "agent";
    // Reading the window takes a moment too: the person sees it at once, not silence.
    this.set({ status: "looking", doing: null });
    const found = await rules.plan(command.intent).catch(() => null);
    if (!this.alive(id)) return "done";
    if (!this.current(id, epoch)) return "interrupted";
    if (!found) return "agent";
    const finish = (say: string) => {
      this.line("Agent", say, "ln-a");
      this.set({ doing: null, outcome: { ...task, say, done: true } });
      return "done" as const;
    };
    if ("refused" in found) return finish(found.refused);
    let plan = found;
    /** The core said that the yes no longer holds: whatever the settings are, it is asked again. */
    let again = false;
    for (;;) {
      const needed = again || plan.risk !== null || (plan.asks !== null && this.asks(plan.asks));
      let action: LiveAction = command.intent.kind === "type"
        ? { type: "type", text: command.intent.text, why: plan.label }
        : { type: "click", x: 0, y: 0, button: "left", double: false, why: plan.label };
      let shot: ScreenCapture | null = null;
      // A picture only to show where the step goes: for the question, or for the preview.
      if (needed || (this.opts.preview && plan.asks)) {
        shot = await this.deps.capture();
        if (!this.alive(id)) return "done";
        if (!this.current(id, epoch)) return "interrupted";
        if (action.type === "click") action = { ...action, ...toPicturePoint(plan, shot) };
        this.set({ shot });
      }
      if (this.opts.preview) {
        if (shot && plan.asks) {
          const at = toPicturePoint(plan, shot);
          this.set({ labels: [{ x: (at.x / shot.width) * 100, y: (at.y / shot.height) * 100, text: plan.label }] });
        }
        this.line("Agent", `Podgląd: ${text}`, "ln-a");
        this.set({ outcome: { ...task, say: "", done: true } });
        return "done";
      }
      if (needed && shot) {
        const risk: LiveRisk | null = plan.risk && { kind: plan.risk, label: plan.label, about: "" };
        const verdict = await this.consent(action, shot, { app: plan.app, window: plan.window }, risk);
        if (!this.alive(id)) return "done";
        if (!this.current(id, epoch) || verdict === "cancel") return "interrupted";
        task.denied = verdict === "deny";
        if (verdict === "deny") {
          this.set({ outcome: { ...task, done: true } });
          notes.push(`użytkownik odrzucił: ${text}`);
          return "done";
        }
      }
      if (!(await this.untilRunning(id))) return "done";
      if (!this.current(id, epoch) || (await this.checkTakeover(epoch))) return "interrupted";
      if (!this.current(id, epoch)) return "interrupted";
      if (this.state.actions >= MAX_SESSION_ACTIONS) {
        this.fail(id, "limit");
        return "done";
      }
      this.set({ status: "acting", doing: action });
      let report: QuickReport;
      try {
        report = await rules.run(plan.id);
      } catch {
        // An error means that nothing was done.
        if (!this.alive(id)) return "done";
        this.set({ doing: null });
        return this.current(id, epoch) ? "agent" : "interrupted";
      }
      if (!this.alive(id)) return "done";
      if (report.state === "ask" && report.plan) {
        plan = report.plan;
        again = true;
        if (!this.current(id, epoch)) return "interrupted";
        continue;
      }
      if (report.state === "gone") {
        this.set({ doing: null });
        return this.current(id, epoch) ? "agent" : "interrupted";
      }
      this.handsOff();
      task.acted++;
      const note = `Desk sam wykonał „${text}”: ${report.text}`;
      notes.push(note);
      this.log.push(note);
      this.set({ actions: this.state.actions + 1 });
      return finish(report.text);
    }
  }

  private consent(
    action: LiveAction, shot: ScreenCapture, target: LiveTarget | null, risk: LiveRisk | null,
  ): Promise<"allow" | "always" | "deny" | "cancel"> {
    // The person sees where the click will land (the cursor marker) next to the card, not only the agent's words.
    const marker = action.type === "click" ? { x: (action.x / shot.width) * 100, y: (action.y / shot.height) * 100 } : null;
    this.set({
      consent: {
        action,
        text: consentText(action),
        frame: shot.path,
        display: `${shot.screenWidth}x${shot.screenHeight}`,
        target: target && { ...target, app: oneLine(target.app, MAX_NAME_CHARS), window: oneLine(target.window, MAX_NAME_CHARS) },
        risk: risk && { kind: risk.kind, label: oneLine(risk.label, MAX_NAME_CHARS), about: oneLine(risk.about, 120) },
      },
      cursor: marker,
    });
    return new Promise((resolve) => {
      this.consentWake = (v) => {
        this.consentWake = null;
        this.handsOff();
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
    let task = { say: "", acted: 0, denied: false };
    /** What the person said and the agent has not heard yet. */
    let unsent: string | null = null;
    try {
      while (this.alive(id)) {
        const fresh = !continuing;
        if (fresh) {
          unsent = await this.waitUtterance(id);
          if (unsent === null) return;
          if (!this.title) this.title = unsent.slice(0, 52);
          this.line("Ty", unsent, "ln-u");
          idleSteps = 0;
          task = { say: "", acted: 0, denied: false };
          this.refusals = 0;
          this.handsOff();
          await this.watch("working");
          if (!this.alive(id)) return;
        } else if (this.pending) {
          this.line("Ty", this.pending, "ln-u");
          unsent = unsent ? `${unsent} ${this.pending}` : this.pending;
          this.pending = null;
        }
        if (!(await this.untilRunning(id))) return;
        const epoch = this.epoch;
        if (!this.current(id, epoch)) {
          continuing = true;
          continue;
        }

        if (fresh && unsent) {
          this.set({ labels: [] });
          const ran = await this.command(id, epoch, unsent, task, notes);
          if (!this.alive(id)) return;
          if (ran === "done") continue;
          if (ran === "interrupted") {
            if (!(await this.untilRunning(id))) return;
            notes.push("Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu.");
            continuing = true;
            continue;
          }
        }

        this.set({ status: "looking", labels: [], consent: null });
        // Read while the screenshot is taken: the list goes to the agent in its place when it says enough.
        const looking = this.deps.look?.().catch(() => null);
        const shot = await this.deps.capture();
        if (!this.alive(id)) return;
        if (!this.current(id, epoch)) {
          if (!(await this.untilRunning(id))) return;
          notes = ["Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu."];
          continuing = true;
          continue;
        }
        let shotTarget: LiveTarget | null = shot.targetApp
          ? { app: shot.targetApp, window: shot.targetWindow ?? "", id: shot.targetId }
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
        const read = await looking;
        if (!this.alive(id)) return;
        let list = read ? usableLook(read, shot) : null;
        this.set({ shot, cursor: null, status: first ? "connecting" : "thinking" });
        if (!this.current(id, epoch)) {
          if (!(await this.untilRunning(id))) return;
          notes = ["Przerwano: użytkownik przejął sterowanie. Zacznij od nowego zrzutu."];
          continuing = true;
          continue;
        }

        const question = () => this.deps.ask(
          buildStepPrompt({ first, utterance: unsent, notes, look: list ?? undefined }),
          list ? null : shot.path,
          () => this.current(id, epoch),
        );
        let reply = await question();
        if (!this.alive(id)) return;
        this.set({ steps: this.state.steps + 1 });
        let parsed = parseReply(reply, shot, list?.items);
        if (list && parsed.look && this.current(id, epoch)) {
          // The same step again, with the picture.
          first = false;
          notes = [];
          list = null;
          this.set({ status: "thinking" });
          reply = await question();
          if (!this.alive(id)) return;
          this.set({ steps: this.state.steps + 1 });
          parsed = parseReply(reply, shot);
        }
        if (this.current(id, epoch)) {
          first = false;
          unsent = null;
          notes = [];
        }

        if (!this.current(id, epoch)) {
          // The person took over or policy changed while the agent was thinking: look again.
          if (!(await this.untilRunning(id))) return;
          notes = ["Użytkownik przejął sterowanie i je oddał. Ekran mógł się zmienić, poprzednia odpowiedź została odrzucona."];
          continuing = true;
          continue;
        }

        if (parsed.error) {
          if (++badReplies > MAX_BAD_REPLIES) throw new Error("Agent odpowiada w złym formacie (oczekiwany JSON).");
          notes = [`Odpowiedź nie była poprawnym obiektem JSON (${parsed.error}). Odpowiedz samym obiektem JSON z polami say, actions, done.`];
          continuing = true;
          continue;
        }
        badReplies = 0;
        this.line("Agent", parsed.say, "ln-a");
        if (parsed.say) task.say = parsed.say;
        notes.push(...parsed.rejected.map((r) => `odrzucono: ${r}`));

        let executed = 0;
        let refused = false;
        let interrupted = false;
        let needRecapture = false;
        for (let idx = 0; idx < parsed.actions.length; idx++) {
          let action = parsed.actions[idx];
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) {
            interrupted = true;
            break;
          }
          if (this.state.actions >= MAX_SESSION_ACTIONS) {
            this.fail(id, "limit");
            return;
          }
          // A click from the list is already in the middle of its control.
          if (action.type === "click" && !list && this.deps.aim) {
            // Before the question, so the person sees and agrees to the very place that gets the click.
            const place = await this.deps.aim(action, shot).catch(() => null);
            if (!this.alive(id)) return;
            if (!this.current(id, epoch)) {
              interrupted = true;
              break;
            }
            if (place) action = { ...action, ...place };
          }
          // What may send, publish, buy or delete is asked about in every mode.
          let risk: LiveRisk | null = null;
          if (needsConsent(action) && action.type !== "open" && !this.opts.preview && this.deps.risk) {
            risk = await this.deps.risk(action, shot).catch((): LiveRisk => ({ kind: "unnamed", label: "", about: "" }));
            if (!this.alive(id)) return;
            if (!this.current(id, epoch)) {
              interrupted = true;
              break;
            }
          }
          const asked = risk !== null || (needsConsent(action) && this.asks(action.type));
          const agreed = asked ? await this.receiver(action, shot, shotTarget) : null;
          if (!this.alive(id)) return;
          if (!this.current(id, epoch)) {
            interrupted = true;
            break;
          }
          const askedAt = this.deps.now();
          if (asked) {
            const verdict = await this.consent(action, shot, agreed, risk);
            if (!this.alive(id)) return;
            if (!this.current(id, epoch) || verdict === "cancel") {
              interrupted = true;
              break;
            }
            task.denied = verdict === "deny";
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
          if (needsConsent(action) && action.type !== "open") {
            const front = shotTarget && this.deps.target ? await this.deps.target().catch(() => null) : shotTarget;
            const gets = asked ? await this.receiver(action, shot, agreed) : agreed;
            if (!this.alive(id)) return;
            if (!this.current(id, epoch)) {
              interrupted = true;
              break;
            }
            if (!sameTarget(shotTarget, front) || !sameTarget(agreed, gets)) {
              notes.push("Okno docelowe zmieniło się przed akcją. Wykonuję nowy zrzut ekranu.");
              needRecapture = true;
              break;
            }
            // The question was about the window as it was, and was answered at some time. What looked ordinary then
            // may be risky now.
            if (asked && this.deps.risk) {
              const now = await this.deps.risk(action, shot).catch((): LiveRisk => ({ kind: "unnamed", label: "", about: "" }));
              if (!this.alive(id)) return;
              if (!this.current(id, epoch)) {
                interrupted = true;
                break;
              }
              const why = risk
                ? spoiled(risk, now, this.deps.now() - askedAt)
                : now && "Po zgodzie ten krok okazał się ryzykowny. Nic nie wykonano. Wykonuję nowy zrzut ekranu.";
              if (why) {
                notes.push(why);
                needRecapture = true;
                break;
              }
            }
          }
          const result = await this.perform(id, epoch, action, shot, agreed, notes);
          if (!this.alive(id)) return;
          this.set({ doing: null });
          if (result === "interrupted") {
            interrupted = true;
            break;
          }
          if (result === "refused") {
            refused = true;
            break;
          }
          if (result === "shown") continue;
          executed++;
          if (needsConsent(action)) task.acted++;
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
        continuing = (needRecapture || interrupted || refused || (!parsed.done && notes.length + executed > 0)) && idleSteps < MAX_IDLE_STEPS;
        // Something new said in the meantime replaces the task: it goes on without an ending.
        if (!continuing && !this.pending) this.set({ outcome: { ...task, done: parsed.done } });
        if (continuing && executed && this.current(id, epoch)) await this.deps.settle();
      }
    } catch (e) {
      if (e instanceof Stopped || !this.alive(id)) return;
      this.set({ blocked: e instanceof LiveBlocked });
      this.fail(id, "error", message(e));
    }
  }

  private fail(id: number, reason: StopReason, error?: string) {
    if (!this.alive(id)) return;
    if (error) this.set({ error });
    this.stop(reason);
  }

  /**
   * "interrupted": paused or superseded before the action was complete. "refused": the Mac did not run it.
   * "shown": the preview, nothing was run.
   */
  private async perform(
    id: number, epoch: number, action: LiveAction, shot: ScreenCapture, agreed: LiveTarget | null, notes: string[],
  ): Promise<"done" | "interrupted" | "refused" | "shown"> {
    const pct = (p: { x: number; y: number }) => ({ x: (p.x / shot.width) * 100, y: (p.y / shot.height) * 100 });
    if (!this.alive(id)) throw new Stopped();
    if (!this.current(id, epoch)) return "interrupted";
    this.set({ status: "acting", doing: action });
    if (this.opts.preview && needsConsent(action)) {
      if (action.type === "click") this.set({ labels: [...this.state.labels, { ...pct(action), text: action.why || "Tutaj" }] });
      notes.push(`podgląd: nie wykonano, tylko pokazano: ${consentText(action)}`);
      return "shown";
    }
    if (action.type === "label") {
      if (this.opts.draw) this.set({ labels: [...this.state.labels, { ...pct(action), text: action.text }] });
      else notes.push(`podpis pominięty (rysowanie wyłączone): „${action.text}”`);
    } else {
      // The last look before touching the Mac: nothing runs once stopped, paused, or superseded.
      if (!this.alive(id)) throw new Stopped();
      if (!this.current(id, epoch)) return "interrupted";
      try {
        await this.deps.exec(action, shot, () => this.current(id, epoch), agreed);
      } catch (e) {
        if (!this.alive(id)) throw new Stopped();
        if (!this.current(id, epoch)) return "interrupted";
        if (e instanceof LiveBlocked || ++this.refusals >= MAX_REFUSALS) throw e;
        notes.push(`nie wykonano: ${consentText(action)} (${message(e)})`);
        return "refused";
      }
      this.refusals = 0;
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
      return stillCurrent ? "done" : "interrupted";
    }
    notes.push(actionNote(action));
    this.log.push(actionNote(action));
    this.set({ actions: this.state.actions + 1 });
    return "done";
  }
}
