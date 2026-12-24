// The microphone of a task for the screen, shared by Ekran na żywo and the bar over the system. It turns the voice
// events of the core into whole sentences and knows which of them were said to it. No DOM, no Tauri.
import type { VoiceEvents, VoiceFinalEvent, VoicePartialEvent } from "@desk2/protocol";
import type { MicLease } from "./micLease";

/** Silence that ends a sentence, for a dictation that does not notice it by itself. */
const PAUSE_MS = 1500;
/** How long a sentence may still come after the microphone was stopped, when its words were already on the screen. */
const LATE_MS = 5000;
/** Codex shows no words on the way and may need this long. An empty sentence tells when there is none. */
const LATE_UNSEEN_MS = 30_000;
const REPEAT_MS = 1500;

export interface LiveMicDeps {
  /**
   * Starts listening in the dictation the person has chosen, or with `local` on this Mac. The answer: the number of the
   * recording, if there is one.
   */
  start(local: boolean): Promise<number | null>;
  /** `captureId`: which recording; null while its number is not known yet. */
  stop(captureId: number | null): Promise<void>;
  lease: MicLease;
  /** That dictation gives the sentence only after it is stopped. */
  endsOnStop(): boolean;
}

export interface LiveMicState {
  /** It listens, or the sentence it has just heard is still on its way. */
  on: boolean;
  /** The words of the sentence so far. */
  heard: string;
}

export class LiveMic {
  private state: LiveMicState = { on: false, heard: "" };
  private listeners = new Set<() => void>();
  private onText: (text: string) => void = () => {};
  private onError: (message: string) => void = () => {};
  /** The grant of the lease; null while closed. */
  private token: number | null = null;
  private local = false;
  private capture: number | null = null;
  /** The recording that was asked for last. It may not listen yet. */
  private asked: number | null = null;
  /** Recordings up to this one are over: nothing that still comes from them is new. */
  private past = 0;
  /** The recording that has just ended without us. */
  private ended: number | null = null;
  /** Stopped to get the sentence. `again`: only for that, so it listens again afterwards. */
  private ending: { again: boolean } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = { text: "", at: 0 };
  private over: ((late: boolean) => void) | undefined;

  constructor(private deps: LiveMicDeps) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  getState = (): LiveMicState => this.state;

  /** From now on sentences go to `onText`. Open already: nothing else changes, unless it is to be heard elsewhere. */
  open(onText: (text: string) => void, onError: (message: string) => void, local = false): void {
    this.onText = onText;
    this.onError = onError;
    const elsewhere = local !== this.local;
    this.local = local;
    if (this.token === null || this.ending || elsewhere) this.begin();
  }

  /**
   * The person has said it all: the sentence still comes, then the microphone is off.
   * `over`: when the sentence is there, or none will come. `late`: it was waited for and nothing came at all.
   */
  commit(over?: (late: boolean) => void): void {
    if (this.token === null) return over?.(false);
    this.over = over;
    this.finish(false);
  }

  close(): void {
    this.over = undefined;
    this.ended = null;
    this.off(true);
  }

  /** The recording that was committed is through. */
  private done(late = false) {
    const over = this.over;
    this.close();
    over?.(late);
  }

  handleState(ev: VoiceEvents["voice://state"]): void {
    if (this.token === null || ev.owner !== "live" || ev.captureId === undefined || ev.captureId <= this.past) return;
    if (ev.listening) {
      if (!this.deps.lease.bindCapture("live", ev.captureId, this.token)) return;
      this.capture = ev.captureId;
      this.set({ on: true });
    } else if (ev.captureId === this.capture && !this.ending) {
      if (ev.bySilence) return this.expect(true);
      // It ended without us: stopping now would only stop whoever has the microphone by this time.
      this.off(false);
      this.ended = ev.captureId;
    }
  }

  handlePartial(ev: VoicePartialEvent): void {
    const heard = ev.text.trim();
    if (!heard || this.ending || !this.mine(ev)) return;
    this.set({ heard });
    if (!this.local && this.deps.endsOnStop()) this.wait(PAUSE_MS, () => this.finish(true));
  }

  handleFinal(ev: VoiceFinalEvent): void {
    const text = ev.text.trim();
    if (!this.mine(ev) || (!text && !this.ending)) return;
    this.wait(null);
    this.set({ heard: "" });
    const token = this.token;
    const now = Date.now();
    const repeated = text === this.last.text && now - this.last.at < REPEAT_MS;
    this.last = { text, at: now };
    if (text && !repeated) this.onText(text);
    if (!this.ending || this.token !== token) return;
    if (this.ending.again) this.begin();
    else this.done();
  }

  handleError(ev: VoiceEvents["voice://error"]): void {
    // The core says first that a broken recording has ended, and only then why.
    const own = this.token === null ? this.ended !== null && ev.captureId === this.ended : (ev.captureId ?? Infinity) > this.past;
    if (ev.owner === "live" && own) this.fail(ev.message);
  }

  private set(p: Partial<LiveMicState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }

  /** The one timer: what happens when nothing comes for `ms`. */
  private wait(ms: number | null, then?: () => void) {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = ms === null || !then ? null : setTimeout(then, ms);
  }

  private mine(ev: VoicePartialEvent | VoiceFinalEvent): boolean {
    if (this.token === null || (ev.captureId ?? Infinity) <= this.past) return false;
    return this.deps.lease.holds("live", this.token) && this.deps.lease.accepts("live", ev, this.capture);
  }

  private off(stop: boolean) {
    const token = this.token;
    if (token === null) return;
    this.wait(null);
    this.token = null;
    if (this.deps.lease.release("live", token) && stop) this.stop();
    this.set({ on: false, heard: "" });
  }

  private stop() {
    void this.deps.stop(this.capture ?? this.asked).catch(() => {});
  }

  /** Nothing more is recorded, but the sentence still comes. `again`: then it listens for the next one. */
  private expect(again: boolean) {
    this.ending = { again };
    this.wait(this.state.heard ? LATE_MS : LATE_UNSEEN_MS, () => (again ? this.begin() : this.done(true)));
  }

  private begin() {
    this.wait(null);
    this.past = Math.max(this.past, this.capture ?? 0, this.asked ?? 0);
    this.capture = null;
    this.asked = null;
    this.ended = null;
    this.ending = null;
    this.last = { text: "", at: 0 };
    const { token } = this.deps.lease.acquire("live");
    this.token = token;
    this.set({ heard: "" });
    this.deps.start(this.local).then(
      (asked) => {
        if (this.token === token) this.asked = asked;
        // Something else since: what this one still tells is not about the next one.
        else this.past = Math.max(this.past, asked ?? 0);
        // Closed in the meantime: nobody would see that it listens.
        if (this.token === null) void this.deps.stop(asked).catch(() => {});
      },
      (e) => {
        if (this.token === token) this.fail(String(e instanceof Error ? e.message : e));
      },
    );
  }

  private finish(again: boolean) {
    this.expect(again);
    this.stop();
    // The words stay on the screen until the sentence comes; without any there is nothing to wait for.
    if (!this.state.heard) this.set({ on: false });
  }

  private fail(message: string) {
    this.close();
    this.onError(message);
  }
}
