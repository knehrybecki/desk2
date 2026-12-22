// What Desk says out loud for the bar, one thing at a time. The bar listens again only when that is over. No DOM, no Tauri.
import type { VoiceEvents, VoiceSpeakingEvent } from "@desk2/protocol";
import { cleanForSpeech } from "./callModel";

/** Nobody tells when somebody else has cut the words short, so they count as over after the longest they can take. */
const longest = (words: string) => 5000 + words.length * 150;

export class BarSpeech {
  private words = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private over: (() => void) | null = null;

  /** `start` queues the words and returns at once. */
  constructor(private start: (words: string) => Promise<void>, private stop: () => Promise<void>) {}

  /** Resolves when it is over, for whatever reason. */
  speak(text: string): Promise<void> {
    this.end();
    this.words = cleanForSpeech(text);
    if (!this.words) return Promise.resolve();
    return new Promise((resolve) => {
      this.over = resolve;
      this.timer = setTimeout(this.end, longest(this.words));
      this.start(this.words).catch(() => {
        if (this.over === resolve) this.end();
      });
    });
  }

  hush(): void {
    if (!this.over) return;
    this.end();
    void this.stop().catch(() => {});
  }

  handleSpeaking(ev: VoiceSpeakingEvent): void {
    if (ev.state === "end" && ev.text === this.words) this.end();
  }

  /** Errors of a microphone have an owner. */
  handleError(ev: VoiceEvents["voice://error"]): void {
    if (!ev.owner) this.end();
  }

  private end = () => {
    clearTimeout(this.timer);
    this.over?.();
    this.over = null;
  };
}
