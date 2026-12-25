// Runs the bar over the system from Desk's window: takes the orders of its page, steers the session and the microphone,
// and sends back what the page should show. Everything outside is injected (see state/bar.tsx). No DOM, no Tauri.
import type { Lang } from "@/i18n";
import { barMarks, barView, quickFrame, quickMarks, type BarMarks, type BarOrder, type BarPermissionId, type BarView } from "./bar";
import type { BarTalk } from "./barTalk";
import type { EveningWords } from "./eveningWords";
import type { LiveMic } from "./liveMic";
import { QuickBar, type QuickDeps } from "./quickBar";
import { plain, spokenAnswer } from "./spokenAnswer";
import { IDLE_STATE, type LiveOutcome, type LiveSession, type LiveState } from "./liveSession";

/** How long a task that is simply over stays on the screen. */
const DONE_MS = 3200;
/** The same while the bar listens for the next one. */
const DONE_LISTENING_MS = 12_000;
/** A microphone nobody speaks to goes off. */
const UNUSED_MIC_MS = 30_000;
/** The same while a question waits: the person may be reading what is on the screen. */
const UNANSWERED_MIC_MS = 120_000;
const CHECK_MS = 1000;

const STOP = ["stop", "anuluj", "przerwij", "zatrzymaj"];

/** Desk works or the person has taken over: nobody talks to the bar then. */
const busy = (s: LiveState) => s.phase === "paused" || (s.phase === "running" && s.status !== "listening" && !s.consent);

export interface BarHostDeps {
  /** The one session of Desk; `start` and `stop` below look after its chat and its microphone too. */
  session: Omit<LiveSession, "start" | "stop">;
  mic: LiveMic;
  /** Takes the place of the microphone when Claude leads conversations. */
  talk?: BarTalk;
  /** Starts a session with the switches that the session has now. */
  start(): void;
  stop(): void;
  /** Whether Desk asks before it clicks and types, from now on and in every later session. */
  remember(ask: boolean): void;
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
  /** What is for Desk itself ("Done for today"): done at once, and answered in one sentence. */
  evening?: EveningWords;
  /** Short commands without a model; without it the bar has none. */
  quick?: Omit<QuickDeps, "mic" | "tr" | "policy">;
  /** Shows the bar without taking the keyboard from the application in front. */
  appear?(): void;
  settings(): {
    /** Control of the computer is on in Options. */
    enabled: boolean;
    /** "Tylko podgląd": nothing is pressed or typed. */
    preview: boolean;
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
  private told = "";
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
  private quickBar: QuickBar | null = null;
  private handed = false;
  /** The bar has come up for a short command only, so it goes with it. */
  private brought = false;
  /** Right ⌘ is down and what is said answers the question of the session. */
  private answering = false;

  constructor(private deps: BarHostDeps) {
    if (deps.quick) {
      this.quickBar = new QuickBar(
        { ...deps.quick, mic: deps.mic, tr: (text, vars) => deps.tr(text, vars), policy: () => deps.settings() },
        {
          changed: () => this.refresh(),
          over: () => this.quickOver(),
          handOver: (words) => {
            this.brought = false;
            this.say(words, true);
            this.handed = true;
            this.refresh();
          },
          takes: (words) => this.tell(words, true),
          rest: () => (deps.session.active ? "listening" : "off"),
        },
      );
    }
    this.live = deps.session.getState();
    this.offs = [deps.session.subscribe(this.sessionChanged), deps.mic.subscribe(this.micChanged)];
    if (deps.talk) this.offs.push(deps.talk.subscribe(() => this.refresh()));
    // Desk's window may have started again and left something on the screen.
    deps.draw(null);
  }

  dispose(): void {
    this.fresh();
    this.deps.talk?.close();
    this.offs.forEach((off) => off());
  }

  /**
   * Right ⌘ held alone (voice://quick). `down`: it has been held long enough;
   * `up`: let go; `cancel`: another key made it an ordinary shortcut.
   */
  quickKey(phase: "down" | "up" | "cancel"): void {
    const quick = this.quickBar;
    if (!quick) return;
    const { session, mic, settings } = this.deps;
    if (phase === "down") {
      const { consent } = session.getState();
      // A conversation with Claude has the microphone, and a task that runs has the screen.
      if ((this.talking && !this.deps.talk?.connecting) || (!consent && busy(session.getState()))) return;
      // One that is only connecting gives way: a short command waits for no Claude.
      if (this.talking) this.deps.talk?.close();
      if (!this.open) {
        this.open = true;
        this.brought = true;
        this.deps.appear?.();
      }
      if (consent) {
        this.answering = true;
        this.dictate(false, true);
      } else if (settings().enabled) {
        this.fresh();
        void this.look();
        quick.down();
      }
      this.refresh();
    } else if (this.answering) {
      this.answering = false;
      if (phase === "up") mic.commit();
      else mic.close();
    } else if (phase === "up") {
      const step = quick.state?.step;
      if (step === "listening" || step === "ask" || step === "numbers") quick.up();
    } else quick.cancel();
  }

  /** The stop keys, pressed twice (live://stop). */
  escape(): void {
    this.quickBar?.escape();
  }

  /** The short command is through: the bar shows what it did before, or goes. */
  private quickOver(): void {
    if (this.brought) this.shut();
    else this.refresh();
  }

  /** Something it shows may have changed outside: a setting, the language. */
  refresh(): void {
    if (!this.open) return;
    // Control switched off: a question or numbers that wait go with it.
    if (!this.deps.settings().enabled && this.quickBar?.state) return this.quickBar.close();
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
    let mode = this.open ? this.view?.mode : undefined;
    this.open = true;
    switch (order.type) {
      case "opened":
        // The person calls the bar itself: the short command gives way.
        if (this.quickBar?.state) {
          this.brought = false;
          this.quickBar.close();
          mode = undefined;
        }
        this.brought = false;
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
        else if (this.talking) this.deps.talk?.close();
        else mic.commit();
        break;
      case "typing":
        // In a conversation one may write and speak in turns.
        if (this.foreign || this.talking) break;
        this.fresh();
        mic.close();
        break;
      case "quick":
        this.quickBar?.pick(order.pick);
        break;
      case "stop":
        if (this.quickBar?.state) this.quickBar.stop();
        else if (this.talking) {
          this.fresh();
          this.stopped = true;
          this.deps.talk?.close();
        } else this.deps.stop();
        break;
      case "resume":
        session.resume();
        break;
      case "retry":
        this.again?.();
        break;
      case "answer": {
        const asked = this.quickBar?.state;
        if (asked?.step === "ask") {
          if (order.frame === quickFrame(asked.plan.id)) this.quickBar!.answer(order.allow);
        } else if (order.allow) this.allow(order.always, order.frame);
        else session.deny(order.frame);
        break;
      }
      case "options": {
        const { type: _, ...patch } = order;
        session.updateOptions(patch);
        if (patch.ask !== undefined) this.deps.remember(patch.ask);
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

  private get talking(): boolean {
    return !!this.deps.talk?.getState();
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
      this.deps.talk?.close();
    } else if (this.deps.settings().enabled && this.handsFree && !this.foreign) this.listen(true);
    this.refresh();
  }

  /** Over which application does the bar wait? */
  private async look() {
    this.app = await this.deps.front().catch(() => "");
    this.refresh();
  }

  /** What Claude has heard in its own conversation. True: it was for Desk, and the conversation is over. */
  heard(text: string): boolean {
    return this.open && this.talking && this.tell(text, true);
  }

  private tell(text: string, spoken: boolean): boolean {
    const answer = this.deps.evening?.(text);
    if (!answer) return false;
    this.fresh();
    this.again = null;
    if (!this.foreign) this.deps.mic.close();
    this.deps.talk?.close();
    const { turn } = this;
    void answer.then(async (said) => {
      if (turn !== this.turn) return;
      this.told = said;
      // Set before it is shown: it does not go away in the middle of its sentence.
      this.speaking = spoken;
      this.refresh();
      if (!spoken) return;
      await this.deps.speak(said);
      if (turn !== this.turn) return;
      this.speaking = false;
      this.refresh();
    });
    return true;
  }

  private say(text: string, spoken: boolean) {
    if (this.tell(text, spoken)) return;
    if (this.talking) return this.deps.talk?.say(text);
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
    if (this.talking) return;
    const { session, talk } = this.deps;
    // A task that the bar has begun by itself goes on with the microphone it began with.
    if (talk?.available && !session.active) {
      this.fresh();
      this.old = session.getState().outcome;
      this.deps.mic.close();
      return talk.open((setup) => {
        if (!this.open) return;
        // Without the conversation the bar listens itself, unless Claude waits for the person: it would do the task too.
        if (!setup) return this.dictate(byItself);
        this.error = setup;
        this.again = () => this.listen(false);
        this.refresh();
      });
    }
    this.dictate(byItself);
  }

  /** `local`: heard on this Mac, whatever dictation is chosen. */
  private dictate(byItself: boolean, local = false) {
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
    }, local);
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
    const answer = spokenAnswer(text, this.view.text, this.view.yes, this.view.no);
    if (answer === "yes" || answer === "always") this.allow(answer === "always", consent.frame);
    else if (answer) session.deny(consent.frame);
    if (answer === "instead") session.say(text);
  };

  /** `always`: Desk does not ask any more, until the person switches it back. */
  private allow(always: boolean, frame: string) {
    const { session, remember } = this.deps;
    // An answer to a question that is gone changes nothing.
    const { consent } = session.getState();
    if (consent?.frame !== frame) return;
    const forAll = always && !consent.risk;
    session.allow(forAll, frame);
    if (forAll) remember(false);
  }

  private micChanged = () => {
    this.micWorked ||= this.deps.mic.getState().on;
    this.refresh();
  };

  private sessionChanged = () => {
    const before = this.live;
    const now = (this.live = this.deps.session.getState());
    // Claude does something now: what it does is shown from here on.
    if (now.doing || now.lines.at(-1)?.cls === "ln-a") this.handed = false;
    if (!this.open) return;
    if (now.phase === "idle" && before.phase !== "idle") this.ended(now);
    else if (before.phase === "idle" && now.phase !== "idle" && !this.own) {
      // Somebody has started a session elsewhere: what the bar was showing belongs to the one before.
      this.quickBar?.close();
      this.fresh();
      this.again = null;
      this.deps.talk?.close();
    } else if (now.consent && !before.consent) {
      if (this.own && this.handsFree) this.listen(true);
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
    this.told = "";
    this.stopped = false;
    this.missing = null;
    this.handed = false;
  }

  /** The bar goes away, together with its own session. */
  private shut() {
    const { mic } = this.deps;
    this.open = false;
    this.brought = false;
    this.answering = false;
    this.quickBar?.close();
    this.fresh();
    this.app = "";
    this.called = false;
    this.again = null;
    if (!this.foreign) mic.close();
    this.deps.talk?.close();
    if (this.own) {
      this.own = false;
      this.deps.stop();
    }
    this.deps.close();
    this.show();
  }

  /** What the bar does by itself when nothing happens. */
  private wait() {
    clearTimeout(this.timer);
    if (this.speaking) return;
    const { mic, talk } = this.deps;
    if (this.talking) {
      if (talk?.getState()?.mode === "listening") this.timer = setTimeout(() => talk.close(), UNANSWERED_MIC_MS);
      return;
    }
    const { on } = mic.getState();
    const quick = this.quickBar?.state?.step;
    // A command that is being said or done waits for itself; its "done" goes away like any other.
    if (quick === "done") this.timer = setTimeout(() => this.quickBar?.close(), DONE_MS);
    else if (quick) return;
    else if (this.view?.mode === "permissions") this.timer = setTimeout(() => void this.check(), CHECK_MS);
    else if (this.view?.mode === "done") this.timer = setTimeout(() => this.shut(), on ? DONE_LISTENING_MS : DONE_MS);
    // Not closed at once: a dictation that shows no words on the way may be in the middle of a long sentence.
    else if (on && !this.foreign) this.timer = setTimeout(() => mic.commit(), this.view?.mode === "consent" ? UNANSWERED_MIC_MS : UNUSED_MIC_MS);
  }

  private shownQuick() {
    const quick = this.quickBar;
    if (!this.open || !quick?.state) return null;
    return quick.state.step === "listening" ? { ...quick.state, heard: quick.heard } : quick.state;
  }

  private show() {
    const { session, mic, muted, settings, tr } = this.deps;
    const { enabled, shortcut, lang } = settings();
    // Closed, it keeps nothing of the last task for the next time it opens.
    let live = this.open ? session.getState() : IDLE_STATE;
    if (live.outcome && live.outcome === this.old) live = { ...live, outcome: null, labels: [] };
    const { on, heard } = mic.getState();
    const talk = this.open ? (this.deps.talk?.getState() ?? null) : null;
    this.view = barView(
      {
        live,
        talk,
        quick: this.shownQuick(),
        handed: this.handed,
        told: this.told,
        app: this.app,
        listening: talk ? talk.mode === "listening" : this.open && on && !(this.foreign && muted()),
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
    const marks = quickMarks(this.shownQuick()) ?? barMarks(live);
    const drawing = JSON.stringify(marks);
    if (drawing === this.drawn) return;
    this.drawn = drawing;
    this.deps.draw(marks);
  }
}
