// Runs the bar over the system from Desk's window: takes the orders of its page, steers the session and the microphone,
// and sends back what the page should show. Everything outside is injected (see state/bar.tsx). No DOM, no Tauri.
import type { Lang } from "@/i18n";
import { barMarks, barView, type BarMarks, type BarOrder, type BarPermissionId, type BarView } from "./bar";
import type { LiveMic } from "./liveMic";
import { IDLE_STATE, type LiveOutcome, type LiveSession, type LiveState } from "./liveSession";

/** How long a task that is simply over stays on the screen. */
const DONE_MS = 3200;
/** The same while the bar listens for the next one. */
const DONE_LISTENING_MS = 12_000;
/** A microphone nobody speaks to goes off. */
const UNUSED_MIC_MS = 30_000;
const CHECK_MS = 1000;

const YES = ["tak", "ok", "okej", "jasne", "dawaj", "potwierdzam", "zrób to"];
const NO = ["nie", "nie rób tego", "odrzuć"];
const STOP = ["stop", "anuluj", "przerwij", "zatrzymaj"];

/** What was said, without the punctuation that dictation adds. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();

/** Desk works or the person has taken over: nobody talks to the bar then. */
const busy = (s: LiveState) => s.phase === "paused" || (s.phase === "running" && s.status !== "listening" && !s.consent);

export interface BarHostDeps {
  /** The one session of Desk; `start` and `stop` below look after its chat and its microphone too. */
  session: Omit<LiveSession, "start" | "stop">;
  mic: LiveMic;
  /** Starts a session with the switches that the session has now. */
  start(): void;
  stop(): void;
  /** The microphone button of a session that somebody started outside of the bar. */
  muted(): boolean;
  mute(on: boolean): void;
  /** The application in front. */
  front(): Promise<string>;
  permissions(): Promise<Record<BarPermissionId, boolean>>;
  openPermission(id: BarPermissionId): void;
  openOptions(tab: "browser" | "shortcuts"): void;
  /** Says it out loud; resolves when it is over or was cut short. */
  speak(text: string): Promise<void>;
  /** Cuts short what `speak` is saying. */
  hush(): void;
  /** Sends the page a new view (JSON). */
  show(view: string): void;
  /** Draws over the other applications, instead of what was there; null takes it away. */
  draw(marks: BarMarks | null): void;
  close(): void;
  settings(): {
    /** Control of the computer is on in Options. */
    enabled: boolean;
    /** The microphone starts by itself and stays on between tasks. */
    listens: boolean;
    shortcut: string;
    lang: Lang;
  };
  tr(text: string, vars?: Record<string, string | number>): string;
}

export class BarHost {
  private open = false;
  private app = "";
  private error = "";
  private stopped = false;
  private missing: Record<BarPermissionId, boolean> | null = null;
  /** The bar has started the session, so it also ends it. */
  private own = false;
  /** An answer from before the bar opened. */
  private old: LiveOutcome | null = null;
  /** The person opened the bar with their voice. */
  private called = false;
  /** The last task came by voice, so the answer does too. */
  private spoken = false;
  private speaking = false;
  /** "Spróbuj ponownie". */
  private again: (() => void) | null = null;
  /** Grows whenever something new begins: whatever still waits for an older one gives up. */
  private turn = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The microphone has started since the bar last asked for it. */
  private micWorked = false;
  private live: LiveState;
  private view: BarView | null = null;
  private sent = "";
  private drawn = "null";
  private offs: (() => void)[];

  constructor(private deps: BarHostDeps) {
    this.live = deps.session.getState();
    this.offs = [deps.session.subscribe(this.sessionChanged), deps.mic.subscribe(this.micChanged)];
    // Desk's window may have started again and left something on the screen.
    deps.draw(null);
  }

  dispose(): void {
    this.fresh();
    this.offs.forEach((off) => off());
  }

  /** Something it shows may have changed outside: a setting, the language. */
  refresh(): void {
    if (!this.open) return;
    if (!this.foreign && this.silenced) this.deps.mic.close();
    this.show();
    this.wait();
  }

  /** Nobody else should see what the bar was showing. */
  lock(): void {
    if (this.open) this.shut();
  }

  handle(order: BarOrder): void {
    const { session, mic } = this.deps;
    if (order.type === "leave") {
      // While it works or asks, the bar stays: this is where Stop and the question are.
      const { phase, status } = session.getState();
      if (phase !== "running" || status === "listening") this.shut();
      return;
    }
    // Desk's window may have started again under a bar that was open.
    const mode = this.open ? this.view?.mode : undefined;
    this.open = true;
    switch (order.type) {
      case "opened":
        this.called ||= order.voice;
        if (!mode || mode === "done" || mode === "error") void this.begin();
        else if (order.voice && !this.foreign && (mode === "idle" || mode === "answer")) this.listen(true);
        break;
      case "say":
        this.say(order.text, false);
        break;
      case "listen":
        if (this.foreign) this.deps.mute(!order.on);
        else if (order.on) this.listen(false);
        else mic.commit();
        break;
      case "typing":
        if (this.foreign) break;
        this.fresh();
        mic.close();
        break;
      case "stop":
        this.deps.stop();
        break;
      case "resume":
        session.resume();
        break;
      case "retry":
        this.again?.();
        break;
      case "answer":
        if (order.allow) session.allow(order.always, order.frame);
        else session.deny(order.frame);
        break;
      case "options": {
        const { type: _, ...patch } = order;
        session.updateOptions(patch);
        break;
      }
      case "permission":
        this.deps.openPermission(order.id);
        break;
      case "settings":
        this.deps.openOptions(order.tab);
        return this.shut();
    }
    this.refresh();
  }

  /** Somebody started the session outside of the bar: it goes on without it, and so does its microphone. */
  private get foreign(): boolean {
    return this.deps.session.active && !this.own;
  }

  /** The person has switched the microphone off in Ekran na żywo, for the session that runs. */
  private get silenced(): boolean {
    const { session, muted } = this.deps;
    return session.active && muted();
  }

  private get handsFree(): boolean {
    return this.called || this.deps.settings().listens;
  }

  /** The person has called the bar for a new task. */
  private async begin() {
    this.fresh();
    this.old = this.deps.session.getState().outcome;
    void this.look();
    const { turn } = this;
    const granted = await this.deps.permissions().catch(() => null);
    if (turn !== this.turn) return;
    if (granted && !granted.screen) {
      this.missing = granted;
      // It would go on listening behind the card.
      if (!this.foreign) this.deps.mic.close();
    } else if (this.deps.settings().enabled && this.handsFree && !this.foreign) this.listen(true);
    this.refresh();
  }

  /** Over which application does the bar wait? */
  private async look() {
    this.app = await this.deps.front().catch(() => "");
    this.refresh();
  }

  private say(text: string, spoken: boolean) {
    this.fresh();
    this.spoken = spoken;
    this.again = () => this.say(text, spoken);
    const { session, mic, settings } = this.deps;
    if (!settings().enabled) return mic.close();
    if (!session.active) {
      this.own = true;
      this.deps.start();
      this.own = session.active;
    }
    session.say(text);
  }

  /** `byItself`: nobody has pressed the microphone, so one that does not even start is not worth a card. */
  private listen(byItself: boolean) {
    if (this.silenced) {
      if (byItself) return;
      this.deps.mute(false);
    }
    this.fresh();
    this.micWorked = false;
    this.deps.mic.open(this.hear, (message) => {
      if (byItself && !this.micWorked) return;
      this.error = message;
      this.again = () => this.listen(false);
      this.refresh();
    });
  }

  private hear = (text: string) => {
    const { session } = this.deps;
    const words = plain(text);
    const { consent } = session.getState();
    if (!words) return;
    if (STOP.includes(words)) return consent ? this.deps.stop() : this.shut();
    if (!consent) return this.say(text, true);
    // The person answers only what they see.
    if (this.view?.mode !== "consent") return;
    // Only an exact answer counts: somebody else may be talking in the room.
    if (YES.includes(words) || words === plain(this.view.yes)) session.allow(false, consent.frame);
    else if (NO.includes(words) || words === plain(this.view.no)) session.deny(consent.frame);
    else if (words.startsWith("nie ")) {
      session.deny(consent.frame);
      session.say(text);
    }
  };

  private micChanged = () => {
    this.micWorked ||= this.deps.mic.getState().on;
    this.refresh();
  };

  private sessionChanged = () => {
    const before = this.live;
    const now = (this.live = this.deps.session.getState());
    if (!this.open) return;
    if (now.phase === "idle" && before.phase !== "idle") this.ended(now);
    else if (before.phase === "idle" && now.phase !== "idle" && !this.own) {
      // Somebody has started a session elsewhere: what the bar was showing belongs to the one before.
      this.fresh();
      this.again = null;
    } else if (now.consent && !before.consent) {
      if (this.own && this.spoken && this.handsFree) this.listen(true);
    } else if (now.outcome && now.outcome !== before.outcome) void this.finished(now.outcome.say);
    // Closed while Desk works, so that a late "tak" cannot answer the next question.
    else if (busy(now) && !this.foreign) this.deps.mic.close();
    this.refresh();
  };

  private async finished(say: string) {
    void this.look();
    if (!this.own || !this.spoken) return;
    this.fresh();
    const { turn } = this;
    if (say) {
      this.speaking = true;
      await this.deps.speak(say);
      if (turn !== this.turn) return;
      this.speaking = false;
    }
    if (this.handsFree) this.listen(true);
    this.refresh();
  }

  private ended({ stopReason, error, blocked }: LiveState) {
    if (stopReason === "locked") return this.shut();
    if (this.own) this.deps.mic.close();
    this.own = false;
    this.fresh();
    if (stopReason === "limit") this.error = this.deps.tr("To już 200 czynności w jednej sesji, dlatego Desk się zatrzymał.");
    else if (stopReason === "error") this.error = error || this.deps.tr("Sesja przerwała się przez błąd.");
    else this.stopped = true;
    if (blocked) void this.check();
  }

  /** Is anything still missing? The card stays until everything on it is granted. */
  private async check() {
    const { turn } = this;
    const granted = await this.deps.permissions().catch(() => this.missing);
    if (turn !== this.turn) return;
    this.missing = granted && !(granted.screen && granted.accessibility) ? granted : null;
    if (this.missing) this.error = "";
    this.refresh();
  }

  /** Something new begins: what the bar was saying, showing or waiting for is over. */
  private fresh() {
    this.turn++;
    clearTimeout(this.timer);
    this.deps.hush();
    this.speaking = false;
    this.error = "";
    this.stopped = false;
    this.missing = null;
  }

  /** The bar goes away, together with its own session. */
  private shut() {
    const { session, mic } = this.deps;
    this.open = false;
    this.fresh();
    this.app = "";
    this.called = false;
    this.again = null;
    if (!this.foreign) mic.close();
    if (this.own) {
      this.own = false;
      this.deps.stop();
    }
    // "Do not ask" chosen before any task holds only as long as the bar.
    if (!session.active) session.updateOptions({ ask: true });
    this.deps.close();
    this.show();
  }

  /** What the bar does by itself when nothing happens. */
  private wait() {
    clearTimeout(this.timer);
    if (this.speaking) return;
    const { mic } = this.deps;
    const { on } = mic.getState();
    if (this.view?.mode === "permissions") this.timer = setTimeout(() => void this.check(), CHECK_MS);
    else if (this.view?.mode === "done") this.timer = setTimeout(() => this.shut(), on ? DONE_LISTENING_MS : DONE_MS);
    // Not closed at once: a dictation that shows no words on the way may be in the middle of a long sentence.
    else if (on && !this.foreign) this.timer = setTimeout(() => mic.commit(), UNUSED_MIC_MS);
  }

  private show() {
    const { session, mic, muted, settings, tr } = this.deps;
    const { enabled, shortcut, lang } = settings();
    // Closed, it keeps nothing of the last task for the next time it opens.
    let live = this.open ? session.getState() : IDLE_STATE;
    if (live.outcome && live.outcome === this.old) live = { ...live, outcome: null, labels: [] };
    const { on, heard } = mic.getState();
    this.view = barView(
      {
        live,
        app: this.app,
        listening: this.open && on && !(this.foreign && muted()),
        heard,
        stopped: this.stopped,
        error: this.error,
        again: this.again !== null,
        off: !enabled,
        missing: this.missing,
        shortcut,
        lang,
      },
      tr,
    );
    const view = JSON.stringify(this.view);
    if (view !== this.sent) this.deps.show((this.sent = view));
    const marks = barMarks(live);
    const drawing = JSON.stringify(marks);
    if (drawing === this.drawn) return;
    this.drawn = drawing;
    this.deps.draw(marks);
  }
}
