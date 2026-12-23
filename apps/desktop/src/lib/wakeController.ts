import type { MicOwner, VoiceAgentEvent, VoiceEvents, VoiceStartOptions } from "@desk2/protocol";
import { MicLease, type MicGrant } from "./micLease";
import type { Screen } from "./nav";

export const WAKE_SETTINGS_KEY = "desk2.voice.wake";
export interface WakeSettings { enabled: boolean; phrase: string }
export type WakePhase = "off" | "starting" | "listening" | "paused" | "error";
export interface WakeSnapshot extends WakeSettings { phase: WakePhase; error: string | null; lastCommand: string | null }
export type WakeCommand =
  | { type: "navigate"; screen: Screen }
  | { type: "coffee" | "lock" | "new-project" | "stop" | "freefall" }
  /** Not a command of Desk: a question for the assistant the person has chosen. */
  | { type: "ask"; text: string };

export function wakePhrase(raw: unknown): string {
  if (typeof raw !== "string") return "hej desk";
  const phrase = raw.trim().toLocaleLowerCase("pl").replace(/\s+/gu, " ");
  return /^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+){0,3}$/u.test(phrase) && phrase.length <= 64 ? phrase : "hej desk";
}

export function loadWakeSettings(storage: Pick<Storage, "getItem"> | null): WakeSettings {
  try {
    const raw = JSON.parse(storage?.getItem(WAKE_SETTINGS_KEY) ?? "null");
    return { enabled: raw?.enabled === true, phrase: wakePhrase(raw?.phrase) };
  } catch { return { enabled: false, phrase: "hej desk" }; }
}

/** Cross-screen settings changes must explicitly carry an opt-in boolean and a valid phrase. */
export function parseWakeSettingsEvent(raw: unknown): WakeSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.enabled !== "boolean" || typeof value.phrase !== "string") return null;
  const phrase = value.phrase.trim().toLocaleLowerCase("pl").replace(/\s+/gu, " ");
  if (!phrase || wakePhrase(phrase) !== phrase) return null;
  return { enabled: value.enabled, phrase };
}

const ROUTES: Record<string, Screen> = {
  start: "start", sesje: "sesje", rozmowę: "rozmowa", rozmowa: "rozmowa", pliki: "pliki",
  przeglądarka: "przegladarka", przeglądarkę: "przegladarka",
  workflow: "workflow", zadania: "workflow", boty: "boty", makiety: "makiety",
  przegląd: "przeglad", automatyzacje: "automaty", głos: "glos", skille: "skille", konta: "konta",
  zdalnie: "zdalnie", serwery: "serwery", docker: "docker", opcje: "opcje", ustawienia: "opcje",
};

/** A deliberately closed local command set. Speech never becomes shell code; what is not here goes to the assistant as a question. */
export function parseWakeCommand(raw: string): WakeCommand | null {
  const text = raw.toLocaleLowerCase("pl").trim().replace(/[.!?]+$/u, "").replace(/\s+/gu, " ");
  if (!text) return null;
  const screen = ROUTES[text.replace(/^(?:otwórz|pokaż|przejdź do) /u, "")];
  if (screen) return { type: "navigate", screen };
  if (text === "kawa") return { type: "coffee" };
  if (text === "zablokuj" || text === "zablokuj desk") return { type: "lock" };
  if (text === "nowy projekt" || text === "utwórz projekt") return { type: "new-project" };
  if (["freefall", "asystent", "cześć", "siema", "hej", "halo", "pomóż", "rozmawiaj"].includes(text)) {
    return { type: "freefall" };
  }
  if (["cisza", "śpij", "wyłącz nasłuch", "stop"].includes(text)) return { type: "stop" };
  return null;
}

interface Backend {
  start(options: VoiceStartOptions): Promise<void>;
  /** Stops only the wake capture, never a call that took the microphone over. */
  stop(captureId?: number): Promise<void>;
  run(command: WakeCommand): Promise<void>;
  error(message: string): void;
}

/** Lives above routes. The backend-ready event, not an optimistic toggle, owns the listening indicator. */
export class WakeController {
  private state: WakeSnapshot = { enabled: false, phrase: "hej desk", phase: "off", error: null, lastCommand: null };
  private listeners = new Set<() => void>();
  private grant: MicGrant | null = null;
  private capture: number | null = null;
  private otherCapture: number | null = null;
  private latestCapture = 0;
  private blocked = false;
  private generation = 0;
  private disposed = false;
  private pendingStop: Promise<void> | null = null;

  constructor(private backend: Backend, private mic: MicLease) {}
  getSnapshot = (): WakeSnapshot => this.state;
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  private patch(patch: Partial<WakeSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  configure(settings: WakeSettings): void {
    this.disposed = false;
    const phrase = wakePhrase(settings.phrase);
    if (phrase !== this.state.phrase) this.stopCapture();
    this.patch({ enabled: settings.enabled, phrase, error: null });
    this.reconcile();
  }

  setBlocked(blocked: boolean): void {
    if (this.blocked === blocked) return;
    this.blocked = blocked;
    this.reconcile();
  }

  private stopCapture(): void {
    this.generation++;
    const grant = this.grant;
    const capture = this.capture;
    this.grant = null;
    this.capture = null;
    if (!grant || !this.mic.release("wake", grant.token)) return;
    const pending = this.backend.stop(capture ?? undefined).catch((e) => this.backend.error(String(e)));
    this.pendingStop = pending;
    void pending.finally(() => { if (this.pendingStop === pending) this.pendingStop = null; });
  }

  private reconcile(): void {
    if (this.disposed || !this.state.enabled) {
      this.stopCapture();
      this.patch({ phase: "off" });
      return;
    }
    if (this.blocked || this.otherCapture !== null || (this.mic.owner !== null && this.mic.owner !== "wake")) {
      this.stopCapture();
      this.patch({ phase: "paused" });
      return;
    }
    if (this.grant && this.mic.holds("wake", this.grant.token)) return;
    const generation = ++this.generation;
    const grant = this.mic.acquire("wake");
    this.grant = grant;
    this.patch({ phase: "starting", error: null });
    const start = () => {
      if (generation !== this.generation || !this.mic.holds("wake", grant.token) || this.blocked) return;
      void this.backend.start({ owner: "wake", wakeWord: this.state.phrase, language: "pl-PL" }).catch((e) => {
        if (generation !== this.generation) return;
        this.mic.release("wake", grant.token);
        this.grant = null;
        this.patch({ phase: "error", error: String(e) });
      });
    };
    if (this.pendingStop) void this.pendingStop.then(start);
    else start();
  }

  handleState = (event: VoiceEvents["voice://state"]): void => {
    if (event.captureId !== undefined) {
      if (event.listening && event.captureId < this.latestCapture) return;
      this.latestCapture = Math.max(this.latestCapture, event.captureId);
    }
    if (event.owner !== "wake") {
      if (event.listening) this.otherCapture = event.captureId ?? -1;
      else if (this.otherCapture === (event.captureId ?? -1)) this.otherCapture = null;
      this.reconcile();
      return;
    }
    if (event.listening && !this.blocked && this.state.enabled && this.grant && event.captureId !== undefined && this.mic.bindCapture("wake", event.captureId, this.grant.token)) {
      this.capture = event.captureId;
      this.patch({ phase: "listening", error: null });
    } else if (!event.listening && this.capture === event.captureId) {
      this.capture = null;
      if (this.grant) this.mic.release("wake", this.grant.token);
      this.grant = null;
      // Capture failure emits voice://error next. No automatic retry storm on permission/device failures.
      this.patch({ phase: this.state.enabled ? "paused" : "off" });
    }
  };

  handleError = (event: VoiceEvents["voice://error"]): void => {
    if (!this.state.enabled || this.blocked || this.otherCapture !== null || event.owner !== "wake") return;
    if (event.captureId !== undefined && event.captureId < this.latestCapture) return;
    if (this.capture !== null && event.captureId !== this.capture) return;
    this.stopCapture();
    this.patch({ phase: "error", error: event.message });
  };

  handleCommand = (event: VoiceAgentEvent): void => {
    if (this.blocked || this.state.phase !== "listening" || event.owner !== ("wake" as MicOwner) || event.captureId !== this.capture || !this.mic.accepts("wake", event)) return;
    const command = parseWakeCommand(event.text) ?? { type: "ask" as const, text: event.text.trim() };
    this.patch({ lastCommand: event.text });
    if (command.type === "stop") this.configure({ ...this.state, enabled: false });
    void this.backend.run(command).catch((e) => this.backend.error(String(e)));
  };

  dispose(): void { this.disposed = true; this.stopCapture(); this.patch({ phase: "off" }); }
}
