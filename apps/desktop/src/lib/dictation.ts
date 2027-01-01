// The dictation into any application (held Fn or right Ctrl, or ⌥⇧D): what the microphone tells, what becomes of the
// words, and what the person sees of it. No DOM, no Tauri; state/live.tsx brings both.
import type { DictationAct, DictationLook } from "@desk2/ui";
import { isPasswordRefusal } from "./passwords";

export type HoldPhase =
  /** The key is down, the microphone is not on yet. */
  | "starting" | "listening" | "recognizing"
  | "typed"
  /** The window took no text, so it waits in the clipboard. */
  | "copied"
  | "unheard" | "denied" | "nodevice" | "password" | "failed";

/** A held key or the dictation that goes on until the same keys again, shown without taking the keyboard. */
export interface HoldState {
  phase: HoldPhase;
  kind: "dictate" | "question";
  /** Nobody holds anything: it ends with the same keys. */
  toggle: boolean;
  /** The key as the core names it ("Fn", "RightCtrl"), or the keys as the person sees them ("⌥⇧D"). */
  key: string;
  /** Words that have their place already, and the ones that are being said. */
  typed: string;
  heard: string;
  /** Since when somebody is heard, ms since 1970. */
  since: number | null;
  took: number;
  /** What the person wants after the words; at the end, what was really done. */
  enter: boolean;
  copy: boolean;
  /** Why it failed, when no other phase says it. */
  message: string;
}

/** What became of the words: `desk` typed nothing, because Desk itself is in front or may not type there. */
export type Dictated = "desk" | "typed" | "entered";

export interface DictationDeps {
  /** Types into the application in front; `enter` after the words, or alone for words that were typed before. */
  insert(text: string, enter: boolean): Promise<Dictated>;
  /** Puts the words into the field of Desk that has the keyboard. */
  deskField(text: string): "typed" | "password" | "none";
  deskEnter(): void;
  copy(text: string): Promise<void>;
  options(): { enter: boolean; copy: boolean };
  /** False where a held key would turn the typed letters into shortcuts (right Ctrl): there the words wait for its end. */
  typesWhileHeld(): boolean;
  show(state: HoldState | null): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

interface Run {
  /** The number of the recording; unknown until the core has started it. */
  id: number | undefined;
  toggle: boolean;
  pressed: boolean;
  state: HoldState;
  /** Words on their way, the ones that some window has, and the ones that no window took. */
  waiting: string;
  written: string;
  lost: string;
  /** Desk's own field has them. */
  inDesk: boolean;
  refused: boolean;
  entered: boolean;
  /** An error stands on the screen: the empty end of the recording does not take it away. */
  troubled: boolean;
  /** Desk was locked: nothing of it is typed any more. */
  dead: boolean;
  work: Promise<void>;
}

/** Fn is pressed for many other things, and then the overlay would only blink. */
export const SHOW_START_MS = 150;
/** Nothing came of a recording: longer than the slowest service may take to write it down. */
const NO_ANSWER_MS = 27_000;
const STAYS_MS: Partial<Record<HoldPhase, number>> = {
  typed: 1600, copied: 6000, password: 4000, unheard: 10_000, denied: 15_000, nodevice: 15_000, failed: 8000,
};

export const holdState = (kind: HoldState["kind"], key: string, more: Partial<HoldState> = {}): HoldState => ({
  phase: "starting", kind, toggle: false, key, typed: "", heard: "", since: null, took: 0, enter: false, copy: false, message: "", ...more,
});

const FRESH = { waiting: "", written: "", lost: "", inDesk: false, refused: false, entered: false, troubled: false, dead: false };
const join = (a: string, b: string) => (a && b ? `${a} ${b}` : a || b);

export class Dictation {
  private run: Run | null = null;
  private timer: unknown = null;
  private shown = false;
  /** The recording that was dropped: what still comes of it is for nobody. */
  private gone: number | undefined;

  constructor(private deps: DictationDeps) {}

  /** The dictation that ends with the same keys is on. */
  get toggled(): boolean {
    return !!this.run?.toggle && this.run.pressed;
  }

  /** The key has gone down. `id` comes with a held key; the other dictation learns it when the microphone is on. */
  begin(key: string, toggle: boolean, id?: number): void {
    const { enter, copy } = this.deps.options();
    this.stopTimer();
    const run: Run = {
      id, toggle, pressed: true, state: holdState("dictate", key, { toggle, enter, copy }),
      ...FRESH, work: Promise.resolve(),
    };
    this.run = run;
    if (toggle || this.shown) this.draw(run);
    else this.after(SHOW_START_MS, () => this.draw(run));
  }

  /** The microphone hears. */
  listening(key: string, toggle: boolean, id?: number): void {
    const known = this.of(id);
    if (!known || (!known.pressed && known.id !== id)) this.begin(key, toggle, id);
    const run = this.run!;
    // The key is up already: the end was told before the beginning.
    if (!run.pressed) return;
    run.id ??= id;
    this.stopTimer();
    this.draw(run, { phase: "listening", since: run.state.since ?? this.deps.now() });
  }

  partial(text: string, id?: number): void {
    const run = this.of(id);
    if (run && !run.troubled && text.trim()) this.draw(run, { heard: text.trim() });
  }

  /** The key is up, or the same keys were pressed again. */
  release(id?: number): void {
    const run = this.of(id);
    if (!run?.pressed) return;
    run.pressed = false;
    if (run.troubled) return;
    this.stopTimer();
    // Let go before the microphone was on: nobody was heard.
    if (run.state.since === null) return this.hide();
    this.draw(run, { phase: "recognizing", took: this.deps.now() - run.state.since });
    this.after(NO_ANSWER_MS, () => this.hide());
  }

  /** Words that are final. `last`: nothing more comes of this recording. */
  final(text: string, last: boolean, id?: number): void {
    if (id !== undefined && id === this.gone) return;
    // Words of a recording that Desk does not know (any more) are typed all the same.
    const run = this.of(id) ?? this.stranger(id);
    const words = text.trim();
    if (words) {
      run.troubled = false;
      run.waiting = join(run.waiting, words);
      this.draw(run, { typed: join(run.state.typed, words), heard: "" });
    }
    const waits = run.pressed && !run.toggle && !this.deps.typesWhileHeld();
    run.work = run.work.then(async () => {
      if (!run.dead && (last || !waits)) await this.write(run, last);
      if (!run.dead && last) await this.finish(run);
    });
  }

  /** `retryable`: the recording is still there. */
  error(message: string, more: { id?: number; kind?: string | null; retryable?: boolean } = {}): void {
    const run = this.of(more.id) ?? this.stranger(more.id);
    run.troubled = true;
    run.pressed = false;
    const phase: HoldPhase = more.kind === "denied" || more.kind === "nodevice" ? more.kind : more.retryable ? "unheard" : "failed";
    this.stopTimer();
    this.draw(run, { phase, message, heard: "" });
    this.leaveSoon(phase);
  }

  /** The same recording is being written down once more. */
  retry(): void {
    const { run } = this;
    if (!run) return;
    run.troubled = false;
    this.stopTimer();
    this.draw(run, { phase: "recognizing" });
    this.after(NO_ANSWER_MS, () => this.hide());
  }

  hide(): void {
    this.stopTimer();
    if (!this.shown) return;
    this.shown = false;
    this.deps.show(null);
  }

  /** Desk is locked, or something else takes over: nothing more is typed or shown. */
  drop(): void {
    if (this.run) {
      this.run.dead = true;
      this.gone = this.run.id ?? this.gone;
    }
    this.run = null;
    this.hide();
  }

  private of(id: number | undefined): Run | null {
    const { run } = this;
    return run && (id === undefined || run.id === undefined || run.id === id) ? run : null;
  }

  private stranger(id: number | undefined): Run {
    const { enter, copy } = this.deps.options();
    const run: Run = {
      id, toggle: false, pressed: false, state: holdState("dictate", "", { phase: "recognizing", enter, copy }),
      ...FRESH, work: Promise.resolve(),
    };
    // Shown only when nothing newer is going on.
    if (!this.run?.pressed) {
      this.run = run;
      this.after(NO_ANSWER_MS, () => this.hide());
    }
    return run;
  }

  private async write(run: Run, last: boolean): Promise<void> {
    const text = run.waiting;
    run.waiting = "";
    const enter = last && run.state.enter && !run.refused && !run.lost && !run.troubled;
    if (!text && !(enter && run.written)) return;
    try {
      const done = await this.deps.insert(text && run.written ? ` ${text}` : text, enter);
      if (run.dead) return;
      if (done === "desk") {
        const field = text ? this.deps.deskField(text) : run.inDesk ? "typed" : "none";
        if (field === "password") run.refused = true;
        if (field === "none") run.lost = join(run.lost, text);
        if (field !== "typed") return;
        run.inDesk = true;
        if (enter) this.deps.deskEnter();
      }
      run.entered = enter && done !== "typed";
      run.written = join(run.written, text);
    } catch (e) {
      if (isPasswordRefusal(e)) run.refused = true;
      else run.lost = join(run.lost, text);
    }
  }

  private async finish(run: Run): Promise<void> {
    const { state } = run;
    if (run.troubled) return;
    const took = state.took || (state.since === null ? 0 : this.deps.now() - state.since);
    run.pressed = false;
    let end: Partial<HoldState> | null = null;
    // A password is neither typed nor left in the clipboard.
    if (run.refused) end = { phase: "password" };
    else if (run.lost) {
      end = await this.deps.copy(run.lost).then(
        () => ({ phase: "copied" as const }),
        (e) => ({ phase: "failed" as const, message: String(e instanceof Error ? e.message : e) }),
      );
    } else if (run.written) {
      const copied = state.copy && (await this.deps.copy(run.written).then(() => true, () => false));
      end = { phase: "typed", enter: run.entered, copy: copied };
    }
    if (run.dead || this.run !== run) return;
    this.stopTimer();
    if (!end) return this.hide();
    this.draw(run, { ...end, took, heard: "" });
    this.leaveSoon(end.phase!);
  }

  private draw(run: Run, more: Partial<HoldState> = {}): void {
    run.state = { ...run.state, ...more };
    if (this.run !== run || run.dead) return;
    this.shown = true;
    this.deps.show(run.state);
  }

  private leaveSoon(phase: HoldPhase): void {
    this.after(STAYS_MS[phase] ?? 1600, () => this.hide());
  }

  private after(ms: number, fn: () => void): void {
    this.stopTimer();
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  private stopTimer(): void {
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }
}

type Tr = (text: string, vars?: Record<string, string | number>) => string;

const KEY_NAMES: Record<string, string> = { RightCtrl: "Prawy Ctrl", RightAlt: "Prawy Alt" };
const countWords = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Everything the overlay says. `app`: the application in front, `mac`: whose settings and keys are meant. */
export function dictationLook(s: HoldState, app: string, mac: boolean, tr: Tr): DictationLook {
  const chord = KEY_NAMES[s.key] ? tr(KEY_NAMES[s.key]!) : s.key;
  const question = s.kind === "question";
  const close = { id: "close" as const, label: tr("Zamknij") };
  const talking = {
    chord, typed: s.typed, heard: s.heard, since: s.since,
    target: !question && app ? tr("do: {x}", { x: app }) : "",
    enter: s.enter && !question ? "Enter" : "",
    copy: s.copy && !question ? tr("kopia") : "",
  };
  switch (s.phase) {
    case "starting":
      return { ...talking, state: "start", title: tr("Włączam mikrofon"), ghost: tr("Mów, gdy ruszy fala"), hint: s.toggle ? "" : tr("Trzymaj {x}") };
    case "listening": {
      const pause = !!s.typed && !s.heard;
      const hint = s.toggle ? tr("Naciśnij {x}, żeby zakończyć") : question ? tr("Puść {x}, żeby wysłać") : pause ? tr("Puść {x}, żeby skończyć") : tr("Puść {x}, żeby wpisać");
      return {
        ...talking, hint, state: pause ? "pause" : "listen",
        title: question ? tr("Słucham i widzę ekran") : pause ? tr("Słucham dalej") : tr("Słucham"),
        ghost: question ? tr("Zadaj pytanie") : tr("Powiedz, co wpisać"),
      };
    }
    case "recognizing":
      return {
        ...talking, state: "work", took: s.took,
        title: question && s.heard ? tr("Wysyłam pytanie") : tr("Rozpoznaję mowę"), hint: question ? "" : tr("Zaraz wpiszę"),
      };
    case "typed": {
      const title = s.enter && s.copy ? tr("Wpisano z Enterem, kopia w schowku") : s.enter ? tr("Wpisano i naciśnięto Enter") : s.copy ? tr("Wpisano, kopia w schowku") : tr("Wpisano");
      const min = Math.floor(s.took / 60_000), sec = String(Math.floor(s.took / 1000) % 60).padStart(2, "0");
      return { state: "done", title, line: tr("Słowa: {n}, czas {time}", { n: countWords(s.typed), time: `${min}:${sec}` }) };
    }
    case "copied":
      return { state: "copied", title: tr("Tekst czeka w schowku"), line: tr("To okno nie przyjęło tekstu. Wklej go: {x}"), chord: mac ? "⌘V" : "Ctrl+V" };
    case "unheard":
      return {
        state: "unheard", title: tr("Nie dosłyszałem"), line: tr("Nagranie jeszcze jest, można rozpoznać je drugi raz."),
        acts: [{ id: "retry", label: tr("Rozpoznaj ponownie") }, close],
      };
    case "denied":
      return {
        state: "nomic", title: tr("Brak dostępu do mikrofonu"),
        line: mac ? tr("Włącz Desk w Prywatność i ochrona, Mikrofon.") : tr("Włącz mikrofon dla aplikacji w ustawieniach systemu."),
        acts: [{ id: "access", label: tr("Otwórz ustawienia") }, close],
      };
    case "nodevice":
      return {
        state: "nodev", title: tr("Nie widzę mikrofonu"), line: tr("Podłącz mikrofon albo wybierz go w ustawieniach dźwięku."),
        acts: [{ id: "sound", label: tr("Ustawienia dźwięku") }, close],
      };
    case "password":
      return { state: "pass", title: tr("To pole hasła"), line: tr("Desk nic tu nie wpisał i niczego nie skopiował.") };
    case "failed":
      return { state: "failed", title: tr("Nie udało się podyktować"), line: s.message, acts: [close] };
  }
}

export const isDictationAct = (value: unknown): value is DictationAct =>
  value === "retry" || value === "access" || value === "sound" || value === "close";
