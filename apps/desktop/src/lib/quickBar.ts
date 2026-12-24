// A short command said with right ⌘ held: from the words to one step, without a model and without a picture of the
// screen. What it means is read in quickCommands.ts, what it would press is found and judged in the core. It only holds
// the state that the bar shows (bar.ts, `quickView`); barHost.ts puts it on the screen. No DOM, no Tauri.
import { riskQuestion } from "./bar";
import { isPasswordRefusal } from "./passwords";
import { latin, parseQuick, sayQuick, suggestQuick, type QuickCommand, type QuickIntent } from "./quickCommands";
import { spokenAnswer } from "./spokenAnswer";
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
}

export interface QuickReport {
  state: "done" | "look" | "unsure" | "gone";
  text: string;
}

export type QuickState =
  | { step: "listening"; heard: string }
  | { step: "working"; text: string }
  | { step: "done"; text: string; ok: boolean }
  /** `suggest`: the closest command, offered. `claude`: the words to hand over. */
  | { step: "notice"; text: string; detail: string; suggest?: { label: string; command: QuickCommand }; claude?: string }
  | { step: "ask"; plan: QuickPlan };

export type Guard = "off" | "listening" | "working";

export interface QuickDeps {
  mic: LiveMic;
  plan(intent: QuickIntent): Promise<QuickPlan | { refused: string } | null>;
  run(id: number): Promise<QuickReport>;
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
  /** The guard that stays when this step is over. */
  rest(): Guard;
}

export class QuickBar {
  state: QuickState | null = null;
  /** Grows whenever something new begins: whatever still waits for an older one gives up. */
  private turn = 0;
  private words: string[] = [];

  constructor(private deps: QuickDeps, private host: QuickHost) {}

  /** What has been heard of the command that is being said. */
  get heard(): string {
    return [...this.words, this.deps.mic.getState().heard].join(" ").trim();
  }

  /** The key is down. A question that waits stays, and what is said now answers it. */
  down(): void {
    if (this.state?.step !== "ask") {
      this.turn++;
      this.state = { step: "listening", heard: "" };
    }
    this.words = [];
    // A recording of its own: what the bar has heard before the key is no part of the command.
    this.deps.mic.close();
    this.deps.mic.open(
      (text) => this.words.push(text),
      (message) => this.set({ step: "notice", text: message, detail: "" }),
    );
    this.host.changed();
  }

  /** The key is let go: the sentence still comes. */
  up(): void {
    const { turn } = this;
    this.deps.mic.commit(() => {
      if (turn === this.turn) void this.said(this.words.join(" ").trim());
    });
  }

  /** Another key joined: it was a shortcut. */
  cancel(): void {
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
    if (this.state.step === "listening" || this.state.step === "ask") this.deps.mic.close();
    this.state = null;
    this.host.over();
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
    this.state = state;
    this.host.changed();
  }

  private async said(text: string): Promise<void> {
    const words = latin(text);
    if (this.state?.step === "ask") {
      if (!words) return;
      const asked = riskQuestion({ kind: this.state.plan.risk!, label: this.state.plan.label, about: "" }, this.state.plan.window, this.deps.tr);
      const answer = spokenAnswer(words, asked.text ?? "", asked.yes ?? "", asked.no ?? "");
      if (answer === "yes" || answer === "always") return this.answer(true);
      // Other words drop the question; a command among them is then done.
      if (answer !== "instead") return answer ? this.answer(false) : undefined;
    }
    // Nothing was heard: the bar goes away.
    if (!words) return this.close();
    const command = parseQuick(words);
    if (!command) return this.unknown(words);
    await this.command(command, words);
  }

  private async command(command: QuickCommand, words: string): Promise<void> {
    if (command.kind === "stop") return this.close();
    if (command.kind !== "do") return this.unknown(words);
    const turn = ++this.turn;
    try {
      const plan = await this.deps.plan(command.intent);
      if (turn !== this.turn) return;
      if (!plan) return this.unknown(words);
      if ("refused" in plan) return this.refused(plan.refused);
      if (plan.risk) return this.set({ step: "ask", plan });
      await this.run(plan, command.intent);
    } catch (e) {
      if (turn === this.turn) this.set({ step: "notice", text: String(e instanceof Error ? e.message : e), detail: "" });
    }
  }

  private async run(plan: QuickPlan, intent?: QuickIntent): Promise<void> {
    const turn = ++this.turn;
    const { tr } = this.deps;
    const text = plan.asks === "click"
      ? tr("Klikam „{x}”", { x: plan.label })
      : intent?.kind === "open"
        ? tr("Otwieram {x}", { x: plan.label })
        : intent ? sayQuick({ kind: "do", intent }) : plan.label;
    this.set({ step: "working", text });
    try {
      await this.deps.guard("working");
      if (turn !== this.turn) return;
      const report = await this.deps.run(plan.id);
      if (turn !== this.turn) return;
      if (report.state === "done") this.set({ step: "done", ok: true, text: report.text });
      else this.set({ step: "notice", text: report.text, detail: "" });
    } catch (e) {
      if (turn === this.turn) this.set({ step: "notice", text: String(e instanceof Error ? e.message : e), detail: "" });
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
