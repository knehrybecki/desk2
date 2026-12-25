// A short command said with right ⌘ held: from the words to one step, without a model and without a picture of the
// screen. What it means is read in quickCommands.ts, what it would press is found and judged in the core. It only holds
// the state that the bar shows (bar.ts, `quickView`); barHost.ts puts it on the screen. No DOM, no Tauri.
import { riskQuestion } from "./bar";
import { isPasswordRefusal } from "./passwords";
import { latin, parseQuick, sayQuick, suggestQuick, type QuickCommand, type QuickIntent } from "./quickCommands";
import { plain, spokenAnswer, type SpokenAnswer } from "./spokenAnswer";
import type { LiveMic } from "./liveMic";
import type { LiveRisk } from "./liveSession";

/** What the core found (`screen_quick_plan`). */
export interface QuickPlan {
  id: number;
  label: string;
  asks: "click" | "type" | null;
  risk: LiveRisk["kind"] | null;
  /** The middle of the control, on the desktop. */
  x: number;
  y: number;
  app: string;
  window: string;
  /** Asked for the second time: the yes came too late, or what it was about has changed. */
  again?: "late" | "changed";
}

export interface QuickReport {
  /** "ask": a yes no longer held, nothing was pressed, and `plan` is to be asked about. */
  state: "done" | "look" | "unsure" | "gone" | "ask";
  text: string;
  late?: boolean;
  plan?: QuickPlan;
}

/** The numbers on the front window (`screen_quick_numbers`); places from the corner of `area`. */
export interface QuickNumbers {
  id: number;
  app: string;
  area: { x: number; y: number; width: number; height: number };
  /** The numbers are those of six parts of the window, and one of them is chosen first. */
  parts: boolean;
  labels: { n: number; x: number; y: number }[];
}

/** The number that was said, while its control is pressed. */
export interface QuickChosen {
  area: QuickNumbers["area"];
  n: number;
  /** Its corner and its middle. */
  at: { x: number; y: number };
  middle: { x: number; y: number };
}

export type QuickState =
  /** `sent`: the key is let go, and what was said is being recognized. */
  | { step: "listening"; heard: string; sent?: boolean }
  | { step: "working"; text: string; chosen?: QuickChosen }
  | { step: "done"; text: string; ok: boolean }
  /** `suggest`: the closest command, offered. `claude`: the words to hand over. */
  | { step: "notice"; text: string; detail: string; suggest?: { label: string; command: QuickCommand }; claude?: string; target?: { x: number; y: number } }
  | { step: "numbers"; found: QuickNumbers; part?: number }
  | { step: "ask"; plan: QuickPlan };

/**
 * An answer without what may be left of a refusal: "nie klikaj" is heard as "klikaj" or "mnie klikaj" when "nie" is lost
 * or misheard. Only what is still a yes after this presses something risky.
 */
const withoutLostNo = (words: string) =>
  plain(words).replace(/^(?:mnie|nic)(?= )/u, "nie").replace(/(^| )(?:rób|klikaj|wpisuj|pisz|naciskaj|otwieraj)(?= |$)/gu, "$1");

/** How often it is looked whether the window with the numbers is still in front. */
const LOOK_MS = 700;

export type Guard = "off" | "listening" | "working";

export interface QuickDeps {
  mic: LiveMic;
  plan(intent: QuickIntent): Promise<QuickPlan | { refused: string } | null>;
  run(id: number): Promise<QuickReport>;
  /** `id`, `part`: the numbers of one part of those that are there. */
  numbers(id?: number, part?: number): Promise<QuickNumbers | { none: true; app: string } | null>;
  pick(id: number, n: number): Promise<QuickPlan | null>;
  /** Which window is in front: another text means another window. */
  window(): Promise<string>;
  /** Read whenever something is about to be done: whether the screen may be controlled, and "Tylko podgląd". */
  policy(): { enabled: boolean; preview: boolean };
  /** Arms the stop keys and the lock that the core asks for before it acts. */
  guard(mode: Guard): Promise<void>;
  tr(text: string, vars?: Record<string, string | number>): string;
}

export interface QuickHost {
  changed(): void;
  /** There is nothing to show any more. */
  over(): void;
  /** The words go to Claude, as if they had been written in the bar. */
  handOver(words: string): void;
  /** The words are for Desk itself, and it does them now. */
  takes(words: string): boolean;
  /** The guard that stays when this step is over. */
  rest(): Guard;
}

export class QuickBar {
  state: QuickState | null = null;
  /** Grows whenever something new begins: whatever still waits for an older one gives up. */
  private turn = 0;
  private words: string[] = [];
  /** The key went down here: only then does letting it go say anything. */
  private held = false;
  private watch: ReturnType<typeof setInterval> | undefined;

  constructor(private deps: QuickDeps, private host: QuickHost) {}

  /** What has been heard of the command that is being said. */
  get heard(): string {
    return [...this.words, this.deps.mic.getState().heard].join(" ").trim();
  }

  /** What is said now answers what is on the screen: a question or the numbers. */
  private get waits(): boolean {
    return this.state?.step === "ask" || this.state?.step === "numbers";
  }

  /** The key is down. A question or numbers that wait stay, and what is said now is about them. */
  down(): void {
    if (!this.waits) {
      this.turn++;
      this.state = { step: "listening", heard: "" };
    }
    this.words = [];
    this.held = true;
    // A recording of its own: what the bar has heard before the key is no part of the command.
    this.deps.mic.close();
    this.deps.mic.open(
      (text) => this.words.push(text),
      (message) => this.set({ step: "notice", text: message, detail: "" }),
      // Heard on this Mac, whatever dictation is chosen: one of a subscription first starts its program.
      true,
    );
    this.host.changed();
  }

  /** The key is let go: the sentence still comes. */
  up(): void {
    if (!this.held) return;
    this.held = false;
    const { turn } = this;
    if (this.state?.step === "listening") this.set({ ...this.state, sent: true });
    this.deps.mic.commit((late) => {
      if (turn !== this.turn) return;
      if (late && this.state?.step === "listening") {
        const { tr } = this.deps;
        return this.set({ step: "notice", text: tr("Rozpoznawanie mowy jeszcze się wczytuje"), detail: tr("Nic się nie zmieniło. Spróbuj jeszcze raz za chwilę.") });
      }
      // Used once: words that were heard before can never answer a later question.
      const said = this.words.join(" ").trim();
      this.words = [];
      void this.said(said);
    });
  }

  /** Another key joined: it was a shortcut. */
  cancel(): void {
    this.held = false;
    this.words = [];
    this.deps.mic.close();
    if (this.state?.step === "listening") this.close();
  }

  /** The stop button, while something is being done. */
  stop(): void {
    this.turn++;
    this.deps.mic.close();
    void this.deps.guard("off").catch(() => {});
    this.set({ step: "done", ok: false, text: this.deps.tr("Zatrzymane") });
  }

  close(): void {
    if (!this.state) return;
    this.turn++;
    if (this.state.step === "listening" || this.waits) this.deps.mic.close();
    this.leave();
    this.held = false;
    this.words = [];
    this.state = null;
    this.host.over();
  }

  /** The stop keys, pressed twice: what waits for an answer goes away. */
  escape(): void {
    if (this.waits) this.close();
  }

  answer(allow: boolean): void {
    const ask = this.state;
    if (ask?.step !== "ask") return;
    this.turn++;
    this.deps.mic.close();
    if (!allow) return this.set({ step: "done", ok: false, text: this.deps.tr("Nie klikam") });
    void this.run(ask.plan);
  }

  /** A button under what was not understood. */
  pick(pick: "suggest" | "claude"): void {
    const notice = this.state;
    if (notice?.step !== "notice") return;
    if (pick === "suggest" && notice.suggest) return void this.command(notice.suggest.command, notice.suggest.label);
    if (pick === "claude" && notice.claude) {
      const words = notice.claude;
      this.turn++;
      this.state = null;
      this.host.handOver(words);
    }
  }

  private set(state: QuickState): void {
    if (state.step !== "numbers") this.leave();
    this.state = state;
    this.host.changed();
  }

  /** The numbers go away: nothing watches the window any more. */
  private leave(): void {
    if (this.watch === undefined) return;
    clearInterval(this.watch);
    this.watch = undefined;
    void this.deps.guard(this.host.rest()).catch(() => {});
  }

  private async said(text: string): Promise<void> {
    const words = latin(text);
    if (this.state?.step === "ask") {
      if (!words) return;
      const asked = riskQuestion({ kind: this.state.plan.risk!, label: this.state.plan.label, about: "" }, this.state.plan.window, this.deps.tr);
      const answers = (said: string) => spokenAnswer(said, asked.text ?? "", asked.yes ?? "", asked.no ?? "");
      const allows = (said: SpokenAnswer | null) => said === "yes" || said === "always";
      const answer = answers(words);
      // A doubtful yes changes nothing: the question stays.
      if (allows(answer)) return allows(answers(withoutLostNo(words))) ? this.answer(true) : undefined;
      // Other words drop the question; a command among them is then done.
      if (answer !== "instead") return answer ? this.answer(false) : undefined;
    }
    if (words && this.host.takes(words)) {
      this.turn++;
      this.leave();
      this.state = null;
      return this.host.changed();
    }
    const command = words ? parseQuick(words) : null;
    // Under numbers, what is neither a number nor a command leaves them there.
    if (this.state?.step === "numbers") {
      if (command?.kind === "number") return this.choose(this.state, command.n);
      if (!command) return;
    }
    // Nothing was heard: the bar goes away.
    if (!words) return this.close();
    if (!command) return this.unknown(words);
    await this.command(command, words);
  }

  private async command(command: QuickCommand, words: string): Promise<void> {
    if (command.kind === "stop") return this.close();
    if (command.kind === "numbers") return this.number(words);
    // "kliknij 5" without numbers on the screen is a button that is called so.
    const intent: QuickIntent | null = command.kind === "do" ? command.intent : command.click ? { kind: "click", name: String(command.n) } : null;
    if (!intent) return this.unknown(words);
    const turn = ++this.turn;
    try {
      const plan = await this.deps.plan(intent);
      if (turn !== this.turn) return;
      if (!plan) return this.unknown(words);
      if ("refused" in plan) return this.refused(plan.refused);
      await this.act(plan, intent);
    } catch (e) {
      this.failed(turn, e);
    }
  }

  /** A plan that is there: asked about first when it is risky, and otherwise done. */
  private async act(plan: QuickPlan, intent?: QuickIntent, chosen?: QuickChosen): Promise<void> {
    // "Tylko podgląd" presses nothing, so there is nothing to ask about.
    if (plan.risk && !(plan.asks && this.deps.policy().preview)) return this.set({ step: "ask", plan });
    await this.run(plan, intent, chosen);
  }

  private failed(turn: number, e: unknown): void {
    if (turn === this.turn) this.set({ step: "notice", text: String(e instanceof Error ? e.message : e), detail: "" });
  }

  /** Numbers on everything that can be pressed in the front window. */
  private async number(words: string): Promise<void> {
    const turn = ++this.turn;
    const { tr } = this.deps;
    try {
      const front = await this.deps.window();
      const found = await this.deps.numbers();
      if (turn !== this.turn) return;
      if (!found) return this.close();
      if ("none" in found) {
        const detail = tr("Ten program nie podaje, co ma na ekranie. Claude może na niego spojrzeć.");
        return this.set({ step: "notice", text: tr("Nie widzę tu przycisków"), detail, claude: words });
      }
      // The stop keys work while the numbers are there.
      void this.deps.guard("listening").catch(() => {});
      clearInterval(this.watch);
      this.watch = setInterval(() => {
        void this.deps.window().then((now) => {
          if (now !== front && this.state?.step === "numbers") this.close();
        }).catch(() => {});
      }, LOOK_MS);
      this.set({ step: "numbers", found });
    } catch (e) {
      this.failed(turn, e);
    }
  }

  /** A number was said over the numbers: a part of the window, or a control. */
  private async choose({ found, part }: Extract<QuickState, { step: "numbers" }>, n: number): Promise<void> {
    const label = found.labels.find((one) => one.n === n);
    // A number that is not there changes nothing.
    if (!label) return;
    const turn = ++this.turn;
    try {
      if (found.parts && part === undefined) {
        const inside = await this.deps.numbers(found.id, n);
        if (turn !== this.turn) return;
        if (!inside || "none" in inside) return this.close();
        return this.set({ step: "numbers", found: inside, part: n });
      }
      const plan = await this.deps.pick(found.id, n);
      if (turn !== this.turn) return;
      if (!plan) return this.set({ step: "done", ok: false, text: this.deps.tr("Ekran się zmienił. Nic nie wykonano.") });
      const middle = { x: plan.x - found.area.x, y: plan.y - found.area.y };
      await this.act(plan, undefined, { area: found.area, n, at: { x: label.x, y: label.y }, middle });
    } catch (e) {
      this.failed(turn, e);
    }
  }

  private async run(plan: QuickPlan, intent?: QuickIntent, chosen?: QuickChosen): Promise<void> {
    const turn = ++this.turn;
    const { tr } = this.deps;
    // Looked at again here: the settings may have changed while a question waited.
    const { enabled, preview } = this.deps.policy();
    if (!enabled) return this.close();
    if (plan.asks && preview) {
      const detail = tr("Zaznaczam, gdzie to jest. Tak ustawiono w „Zgody klikania”.");
      return this.set({ step: "notice", text: tr("Tylko podgląd: nic nie zmieniam"), detail, target: { x: plan.x, y: plan.y } });
    }
    const text = plan.asks === "click"
      ? plan.label ? tr("Klikam „{x}”", { x: plan.label }) : tr("Klikam")
      : intent?.kind === "open"
        ? tr("Otwieram {x}", { x: plan.label })
        : intent ? sayQuick({ kind: "do", intent }) : plan.label;
    this.set({ step: "working", text, chosen });
    try {
      await this.deps.guard("working");
      if (turn !== this.turn) return;
      const report = await this.deps.run(plan.id);
      if (turn !== this.turn) return;
      if (report.state === "ask" && report.plan) this.set({ step: "ask", plan: { ...report.plan, again: report.late ? "late" : "changed" } });
      else if (report.state === "done") this.set({ step: "done", ok: true, text: report.text });
      else this.set({ step: "notice", text: report.text, detail: "" });
    } catch (e) {
      this.failed(turn, e);
    } finally {
      await this.deps.guard(this.host.rest()).catch(() => {});
    }
  }

  private refused(why: string): void {
    const { tr } = this.deps;
    if (!isPasswordRefusal(why)) return this.set({ step: "notice", text: why, detail: "" });
    this.set({ step: "notice", text: tr("Haseł nie wpisuję"), detail: tr("To pole hasła. Wpisz je z klawiatury.") });
  }

  /** Nothing is guessed and nothing done: the closest command is offered, or Claude. */
  private unknown(words: string): void {
    const { tr } = this.deps;
    const command = suggestQuick(words);
    this.set({
      step: "notice",
      text: tr("Nie rozumiem „{x}”", { x: words.replace(/[.!?]+$/u, "") }),
      detail: command ? tr("Nic się nie zmieniło. Chodziło o to?") : tr("Nic się nie zmieniło."),
      suggest: command ? { label: sayQuick(command), command } : undefined,
      claude: words,
    });
  }
}
