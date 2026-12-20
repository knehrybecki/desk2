import { assertBrowserPreview } from "./runtime";
import type { IncomingCallEvent, VoiceSpeakingEvent } from "@desk2/protocol";

/** Browser stand-in for TTS (`voice_speak*`, `voice://speaking`) and incoming agent calls (`call://incoming`). */
type Listener<T> = (e: T) => void;

const speakingListeners = new Set<Listener<VoiceSpeakingEvent>>();
const incomingListeners = new Set<Listener<IncomingCallEvent>>();

const speakQueue: string[] = [];
let speakingText: string | null = null;
let speakTimer: number | null = null;

function subscribe<T>(set: Set<Listener<T>>, cb: Listener<T>): () => void {
  const own: Listener<T> = (e) => cb(e);
  set.add(own);
  return () => {
    set.delete(own);
  };
}

export const voiceFixtureListenSpeaking = (cb: Listener<VoiceSpeakingEvent>) =>
  (assertBrowserPreview(), subscribe(speakingListeners, cb));

export const callFixtureListenIncoming = (cb: Listener<IncomingCallEvent>) =>
  (assertBrowserPreview(), subscribe(incomingListeners, cb));

function emitSpeaking(state: "start" | "end", text: string): void {
  const ev: VoiceSpeakingEvent = { state, text };
  speakingListeners.forEach((l) => l(ev));
}

function pumpQueue(): void {
  if (speakingText !== null) return;
  const next = speakQueue.shift();
  if (!next) return;
  speakingText = next;
  emitSpeaking("start", next);
  // Rough speech duration estimate (~14 chars/s), clamped so browser dev feels responsive.
  const ms = Math.min(4500, Math.max(900, next.length * 65));
  speakTimer = window.setTimeout(() => {
    const done = speakingText;
    speakingText = null;
    speakTimer = null;
    if (done !== null) emitSpeaking("end", done);
    pumpQueue();
  }, ms);
}

export function voiceFixtureSpeak(text: string): void {
  assertBrowserPreview();
  const trimmed = text.trim();
  if (!trimmed) return;
  speakQueue.push(trimmed);
  pumpQueue();
}

export function voiceFixtureSpeakStop(): void {
  assertBrowserPreview();
  speakQueue.length = 0;
  if (speakTimer !== null) {
    window.clearTimeout(speakTimer);
    speakTimer = null;
  }
  if (speakingText !== null) {
    const prev = speakingText;
    speakingText = null;
    emitSpeaking("end", prev);
  }
}

export function callFixtureStart(call: IncomingCallEvent): void {
  assertBrowserPreview();
  incomingListeners.forEach((l) => l(call));
}
