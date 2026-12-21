// Pure call logic (zero React/Tauri dependencies):
// - Polish-aware sentence splitting for streaming TTS
// - Barge-in detection from voice://level
// - Call state machine (idle -> ringing -> active -> ended / declined)
import { assertBrowserPreview } from "./runtime";
import type { CallPhase, ChatEvent, IncomingCallEvent } from "@desk2/protocol";

export interface CallLine {
  role: "u" | "a";
  text: string;
  at: number;
}

export interface CallState {
  error: string | null;
  phase: CallPhase;
  call: IncomingCallEvent | null;
  chatId: string | null;
  lines: CallLine[];
  muted: boolean;
  listening: boolean;
  speaking: boolean;
  /** True while waiting for the agent's first streaming token. */
  thinking: boolean;
  /** True when Live voice runs inline inside the chat composer instead of full-screen overlay. */
  inline: boolean;
  /** Latest normalized 0..1 microphone level for reactive Live orb animation. */
  micLevel: number;
  bargeInEnabled: boolean;
  /** Freefall mode: automatically captures the screen on every spoken turn. */
  screenVision: boolean;
  startedAt: number | null;
  endedAt: number | null;
  elapsedSec: number;
  /** Count of consecutive voice://level frames above the barge-in threshold. */
  hotFrames: number;
  /** True while an assistant reply turn is actively streaming into the last line. */
  streamingReply: boolean;
}

export type CallAction =
  | { type: "error"; message: string | null }
  | { type: "incoming"; call: IncomingCallEvent; at: number }
  | { type: "start_live"; call: IncomingCallEvent; chatId: string; at: number; screenVision?: boolean; inline?: boolean }
  | { type: "set_inline"; inline: boolean }
  | { type: "answer"; chatId: string; at: number }
  | { type: "decline"; at: number }
  | { type: "end"; at: number }
  | { type: "reset" }
  | { type: "toggle_mute" }
  | { type: "toggle_screen_vision" }
  | { type: "set_screen_vision"; enabled: boolean }
  | { type: "set_muted"; muted: boolean }
  | { type: "set_listening"; listening: boolean }
  | { type: "set_speaking"; speaking: boolean }
  | { type: "set_thinking"; thinking: boolean }
  | { type: "set_mic_level"; level: number }
  | { type: "set_barge_in"; enabled: boolean }
  | { type: "set_hot_frames"; hotFrames: number }
  | { type: "append_line"; role: "u" | "a"; text: string; at: number }
  | { type: "stream_reply_delta"; text: string; at: number }
  | { type: "finish_reply_stream" }
  | { type: "tick"; at: number };

export const initialCallState = (): CallState => ({
  error: null,
  phase: "idle",
  call: null,
  chatId: null,
  lines: [],
  muted: false,
  listening: false,
  speaking: false,
  thinking: false,
  inline: false,
  micLevel: 0,
  bargeInEnabled: true,
  screenVision: false,
  startedAt: null,
  endedAt: null,
  elapsedSec: 0,
  hotFrames: 0,
  streamingReply: false,
});

export function callReducer(state: CallState, action: CallAction): CallState {
  switch (action.type) {
    case "error": return { ...state, error: action.message };
    case "incoming":
      // Do not hijack an already ringing or active call.
      if (state.phase === "ringing" || state.phase === "active") return state;
      return {
        ...initialCallState(),
        bargeInEnabled: state.bargeInEnabled,
        phase: "ringing",
        call: action.call,
      };

    case "start_live":
      if (state.phase === "active") return state;
      return {
        ...initialCallState(),
        bargeInEnabled: state.bargeInEnabled,
        screenVision: Boolean(action.screenVision),
        inline: Boolean(action.inline),
        muted: state.muted,
        phase: "active",
        call: action.call,
        chatId: action.chatId,
        listening: !state.muted,
        startedAt: action.at,
      };

    case "set_inline":
      return state.inline === action.inline ? state : { ...state, inline: action.inline };

    case "answer":
      if (state.phase !== "ringing") return state;
      return {
        ...state,
        phase: "active",
        chatId: action.chatId,
        listening: !state.muted,
        startedAt: action.at,
        endedAt: null,
        elapsedSec: 0,
        hotFrames: 0,
        streamingReply: false,
      };

    case "decline":
      if (state.phase !== "ringing") return state;
      return {
        ...state,
        phase: "declined",
        listening: false,
        speaking: false,
        endedAt: action.at,
        hotFrames: 0,
        streamingReply: false,
      };

    case "end":
      if (state.phase !== "ringing" && state.phase !== "active") return state;
      return {
        ...state,
        phase: "ended",
        listening: false,
        speaking: false,
        thinking: false,
        micLevel: 0,
        endedAt: action.at,
        hotFrames: 0,
        streamingReply: false,
      };

    case "reset":
      return { ...initialCallState(), bargeInEnabled: state.bargeInEnabled };

    case "toggle_mute": {
      const muted = !state.muted;
      return {
        ...state,
        muted,
        listening: muted ? false : state.phase === "active",
        hotFrames: muted ? 0 : state.hotFrames,
      };
    }

    case "toggle_screen_vision":
      return { ...state, screenVision: !state.screenVision };

    case "set_screen_vision":
      return state.screenVision === action.enabled ? state : { ...state, screenVision: action.enabled };

    case "set_muted":
      return {
        ...state,
        muted: action.muted,
        listening: action.muted ? false : state.phase === "active",
        hotFrames: action.muted ? 0 : state.hotFrames,
      };

    case "set_listening":
      return state.listening === action.listening ? state : { ...state, listening: action.listening };

    case "set_speaking":
      return state.speaking === action.speaking
        ? state
        : {
            ...state,
            speaking: action.speaking,
            thinking: action.speaking ? false : state.thinking,
            hotFrames: action.speaking ? state.hotFrames : 0,
          };

    case "set_thinking":
      return state.thinking === action.thinking ? state : { ...state, thinking: action.thinking };

    case "set_mic_level": {
      const clamped = Number.isFinite(action.level) ? Math.max(0, Math.min(1, action.level)) : 0;
      return Math.abs(state.micLevel - clamped) < 0.02 ? state : { ...state, micLevel: clamped };
    }

    case "set_barge_in":
      return state.bargeInEnabled === action.enabled
        ? state
        : { ...state, bargeInEnabled: action.enabled, hotFrames: action.enabled ? state.hotFrames : 0 };

    case "set_hot_frames":
      return state.hotFrames === action.hotFrames ? state : { ...state, hotFrames: action.hotFrames };

    case "append_line": {
      const text = action.text.trim();
      if (!text) return state;
      return {
        ...state,
        streamingReply: false,
        lines: [...state.lines, { role: action.role, text, at: action.at }],
      };
    }

    case "stream_reply_delta": {
      if (!action.text) return state;
      if (state.streamingReply && state.lines.length > 0 && state.lines[state.lines.length - 1].role === "a") {
        const last = state.lines[state.lines.length - 1];
        return {
          ...state,
          thinking: false,
          lines: [...state.lines.slice(0, -1), { ...last, text: last.text + action.text }],
        };
      }
      return {
        ...state,
        thinking: false,
        streamingReply: true,
        lines: [...state.lines, { role: "a", text: action.text, at: action.at }],
      };
    }

    case "finish_reply_stream":
      return (state.streamingReply || state.thinking)
        ? { ...state, streamingReply: false, thinking: false }
        : state;

    case "tick": {
      if (state.phase !== "active" || state.startedAt === null) return state;
      const elapsedSec = Math.max(0, Math.floor((action.at - state.startedAt) / 1000));
      return elapsedSec === state.elapsedSec ? state : { ...state, elapsedSec };
    }
  }
}

export function formatCallDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

// ── Barge-in detection ───────────────────────────────────────────────────────

export const DEFAULT_BARGE_THRESHOLD = 0.28;
export const DEFAULT_BARGE_MIN_FRAMES = 3;

export interface BargeInInput {
  phase: CallPhase;
  bargeInEnabled: boolean;
  speaking: boolean;
  muted: boolean;
  level: number;
  hotFrames: number;
  threshold?: number;
  minHotFrames?: number;
}

export interface BargeInDecision {
  trigger: boolean;
  hotFrames: number;
}

/** Triggers barge-in only after consecutive loud user frames while TTS plays. */
export function evaluateBargeIn(input: BargeInInput): BargeInDecision {
  const threshold = input.threshold ?? DEFAULT_BARGE_THRESHOLD;
  const minHotFrames = input.minHotFrames ?? DEFAULT_BARGE_MIN_FRAMES;
  if (input.phase !== "active" || !input.bargeInEnabled || !input.speaking || input.muted) {
    return { trigger: false, hotFrames: 0 };
  }
  if (!Number.isFinite(input.level) || input.level < threshold) {
    return { trigger: false, hotFrames: 0 };
  }
  const next = input.hotFrames + 1;
  if (next >= minHotFrames) {
    return { trigger: true, hotFrames: 0 };
  }
  return { trigger: false, hotFrames: next };
}

// ── Sentence splitting for streaming TTS ─────────────────────────────────────

const ABBREVIATIONS = new Set([
  "np", "tzn", "itd", "itp", "prof", "dr", "mgr", "inż", "tel", "ul", "nr",
  "pkt", "ok", "etc", "vs", "mr", "mrs", "ms", "r", "w", "s", "p", "str", "al",
  "pl", "godz", "min", "sek", "m.in", "e.g", "i.e",
]);

function endsWithAbbreviation(textBeforeDot: string): boolean {
  const m = /([\p{L}.]+)$/u.exec(textBeforeDot.trimEnd());
  if (!m) return false;
  const token = m[1].toLowerCase().replace(/^\.+|\.+$/g, "");
  return ABBREVIATIONS.has(token);
}

/** Strips markdown formatting so TTS reads natural prose instead of symbols. */
export function cleanForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " (fragment kodu) ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface SentenceBuffer {
  pending: string;
}

export const emptySentenceBuffer = (): SentenceBuffer => ({ pending: "" });

/**
 * Feeds a streaming text delta into the buffer and emits every complete
 * sentence (keeping incomplete text, decimals, and common Polish abbreviations
 * buffered until more text arrives or `flushSentenceBuffer` is called).
 */
export function pushSentenceChunk(
  buf: SentenceBuffer,
  chunk: string,
): { sentences: string[]; rest: SentenceBuffer } {
  const text = buf.pending + chunk;
  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    // Paragraph break (blank line) always flushes what came before it.
    if (ch === "\n" && text[i + 1] === "\n") {
      const candidate = cleanForSpeech(text.slice(start, i));
      if (candidate) sentences.push(candidate);
      while (i + 1 < text.length && text[i + 1] === "\n") i++;
      start = i + 1;
      continue;
    }

    if (ch !== "." && ch !== "!" && ch !== "?" && ch !== "…") continue;

    // Wait for trailing whitespace/newline so "3.14", "v2.0", or "..." stays together.
    const next = text[i + 1];
    if (next === undefined) break;
    if (next === "." || next === "!" || next === "?" || next === "…") continue;
    if (!/\s/.test(next)) continue;

    // Skip single-letter initials and common abbreviations on periods.
    if (ch === ".") {
      const before = text.slice(start, i);
      const prev = text[i - 1];
      if (prev && /\d/.test(prev) && i + 2 < text.length && /\d/.test(text[i + 2])) continue;
      if (endsWithAbbreviation(before)) continue;
    }

    const raw = text.slice(start, i + 1);
    const cleaned = cleanForSpeech(raw);
    if (cleaned) sentences.push(cleaned);
    start = i + 1;
  }

  return { sentences, rest: { pending: text.slice(start).replace(/^\s+/, "") } };
}

export function flushSentenceBuffer(
  buf: SentenceBuffer,
): { sentence: string | null; rest: SentenceBuffer } {
  const cleaned = cleanForSpeech(buf.pending);
  return {
    sentence: cleaned.length > 0 ? cleaned : null,
    rest: { pending: "" },
  };
}

/** Splits a complete block of text into clean speakable sentences. */
export function splitSentences(text: string): string[] {
  const pushed = pushSentenceChunk(emptySentenceBuffer(), text);
  const flushed = flushSentenceBuffer(pushed.rest);
  return flushed.sentence ? [...pushed.sentences, flushed.sentence] : pushed.sentences;
}

// ── Chat event extraction ────────────────────────────────────────────────────

export type ReplySignal =
  | { kind: "none" }
  | { kind: "delta"; text: string }
  | { kind: "end" }
  | { kind: "error"; message: string };

export function extractReplySignal(event: ChatEvent, activeChatId: string | null): ReplySignal {
  if (!activeChatId || event.chatId !== activeChatId) return { kind: "none" };
  switch (event.type) {
    case "text_delta":
      return { kind: "delta", text: event.text };
    case "turn_end":
      return { kind: "end" };
    case "error":
      return { kind: "error", message: event.message };
    default:
      return { kind: "none" };
  }
}

let simulatedRings = 0;

/** A fresh simulated ring each time: one id per ringing occurrence, never reused. */
export function newSimulatedCall(): IncomingCallEvent {
  assertBrowserPreview();
  simulatedRings += 1;
  return { ...DEFAULT_SIMULATED_CALL, id: `demo-call-${Date.now().toString(36)}-${simulatedRings}` };
}

export const DEFAULT_SIMULATED_CALL: IncomingCallEvent = {
  id: "demo-call-1",
  agent: "claude",
  title: "Claude dzwoni",
  subtitle: "acme-crm · lider · konto #1",
  reason: "Cześć, tu Claude z acme-crm. Testy webhooków są zielone, została migracja bazy na stagingu. Zatwierdzasz?",
  initialPrompt: null,
};

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Returns true when `cwd` is a non-empty absolute path without control chars. */
export function isValidCallCwd(cwd: string | null | undefined): cwd is string {
  const trimmed = cwd?.trim();
  if (!trimmed || hasControlChars(trimmed)) return false;
  return trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("\\\\");
}

export interface CallFolderInfo {
  /** Project name (empty for isolated calls). */
  name: string;
  /** Folder path to display (empty when unknown). */
  path: string;
  /** True when no valid project is attached and the call runs in read-only mode. */
  readOnly: boolean;
}

/** Describes the folder and permission mode shown before answering a call. */
export function describeCallFolder(
  call: IncomingCallEvent,
  _home: string,
  projects: readonly { path: string; name: string }[] = [],
): CallFolderInfo {
  if (isValidCallCwd(call.cwd)) {
    const trimmed = call.cwd.trim();
    const matched = projects.find((p) => p.path === trimmed);
    const fallbackName = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
    return {
      name: matched?.name || fallbackName,
      path: trimmed,
      readOnly: false,
    };
  }
  return {
    name: "",
    path: "",
    readOnly: true,
  };
}
