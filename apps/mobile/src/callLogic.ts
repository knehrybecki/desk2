// Pure logic of the phone's voice call: the state machine, splitting a reply into
// sentences for text-to-speech, and the polling backoff. No React, no native modules.

export interface PendingRing {
  id: string;
  /** Who is calling. */
  agent?: string;
  title: string;
  reason: string;
  project: string | null;
  initialPrompt: string | null;
  /** When the desktop started ringing: with `id` it names one ringing occurrence. */
  ts?: number;
}

export type CallPhase =
  | 'idle'
  | 'ringing'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'ended';

export interface CallTurnLine {
  id: string;
  who: 'a' | 'u';
  text: string;
}

export interface CallState {
  phase: CallPhase;
  /** The ring being answered, null when the user started the call. */
  ring: PendingRing | null;
  callId: string | null;
  lines: CallTurnLine[];
  muted: boolean;
  /** Seconds since the call connected. */
  sec: number;
  /** Last failure, cleared by the next thing the user says. */
  error: string | null;
  /** What can be done about it: collect the reply of a turn that still runs, or send refused words again. */
  again: 'collect' | 'send' | null;
  /** Why the call ended before anyone could talk, when the screen has a way out. */
  failure: 'mic' | 'offline' | null;
  /** The user writes: the microphone waits and nothing is read aloud. */
  typing: boolean;
  /** Words that are still being said. */
  heard: string;
  /** The reading of the last reply was stopped. */
  cut: boolean;
  /** `sec` when the agent began to think. */
  since: number;
  seq: number;
  /** The agent said only that it is working: its answer is still to come. */
  working?: boolean;
}

export type CallEvent =
  | { type: 'ring'; ring: PendingRing | null }
  | { type: 'ring_gone'; id: string }
  | { type: 'answer' }
  | { type: 'connected'; callId: string; greeting: string | null }
  | { type: 'heard'; text: string; typed?: boolean }
  | { type: 'interim'; text: string }
  | { type: 'typing'; on: boolean }
  | { type: 'reply'; text: string }
  /** A longer job: say so once, then wait on. */
  | { type: 'working'; text: string }
  | { type: 'spoken' }
  | { type: 'barge_in' }
  /** `fatal`: the call cannot go on (it is gone on the desktop, or access was withdrawn). */
  | { type: 'fail'; message: string; fatal?: boolean; again?: CallState['again']; failure?: CallState['failure'] }
  /** Something went wrong beside the talk itself: the call goes on as it is. */
  | { type: 'note'; message: string }
  | { type: 'retry' }
  | { type: 'dismiss' }
  | { type: 'toggle_mute' }
  | { type: 'tick' }
  | { type: 'decline' }
  | { type: 'end' }
  | { type: 'reset' };

export function initialCallState(): CallState {
  return { phase: 'idle', ring: null, callId: null, lines: [], muted: false, sec: 0, error: null, again: null, failure: null, typing: false, heard: '', cut: false, since: 0, seq: 0 };
}

const LIVE: ReadonlySet<CallPhase> = new Set(['listening', 'thinking', 'speaking']);

function withLine(s: CallState, who: 'a' | 'u', text: string): CallState {
  return { ...s, seq: s.seq + 1, lines: [...s.lines, { id: `cl-${s.seq + 1}`, who, text }] };
}

export function callReducer(s: CallState, e: CallEvent): CallState {
  switch (e.type) {
    case 'ring':
      return s.phase === 'idle' ? { ...s, phase: 'ringing', ring: e.ring } : s;
    case 'ring_gone':
      return s.phase === 'ringing' && s.ring?.id === e.id ? { ...s, phase: 'ended' } : s;
    case 'answer':
      return s.phase === 'ringing' ? { ...s, phase: 'connecting', error: null } : s;
    case 'connected': {
      if (s.phase !== 'connecting') return s;
      const greeting = e.greeting?.trim() ?? '';
      const next = { ...s, callId: e.callId, error: null };
      return greeting
        ? { ...withLine(next, 'a', greeting), phase: 'speaking' }
        : { ...next, phase: 'listening' };
    }
    case 'heard': {
      const text = e.text.trim();
      // Written words are sent whatever the microphone does.
      if (s.phase !== 'listening' || !text || (!e.typed && (s.muted || s.typing))) return s;
      return { ...withLine(s, 'u', text), phase: 'thinking', since: s.sec, error: null, again: null, heard: '', cut: false };
    }
    case 'interim':
      return s.phase === 'listening' && !s.muted && !s.typing ? { ...s, heard: e.text.trim() } : s;
    case 'typing': {
      const next = { ...s, typing: e.on, heard: '' };
      // Whoever writes does not want to be read to.
      return e.on && s.phase === 'speaking' ? { ...next, phase: s.working ? 'thinking' : 'listening' } : next;
    }
    case 'reply': {
      if (s.phase !== 'thinking' && !s.working) return s;
      const text = e.text.trim();
      const next = { ...s, working: false };
      return text ? { ...withLine(next, 'a', text), phase: 'speaking' } : { ...next, phase: 'listening' };
    }
    case 'working':
      return s.phase === 'thinking' ? { ...withLine(s, 'a', e.text), phase: 'speaking', working: true } : s;
    case 'spoken':
    case 'barge_in':
      return s.phase === 'speaking' ? { ...s, phase: s.working ? 'thinking' : 'listening', cut: e.type === 'barge_in' } : s;
    case 'fail': {
      if (s.working) return callReducer({ ...s, phase: 'thinking', working: false }, e);
      const why = { error: e.message, again: e.again ?? null, failure: e.failure ?? null, heard: '' };
      if (s.phase === 'connecting' || (e.fatal && LIVE.has(s.phase))) return { ...s, ...why, phase: 'ended' };
      if (!LIVE.has(s.phase)) return s;
      return { ...s, ...why, phase: s.phase === 'thinking' ? 'listening' : s.phase };
    }
    case 'note':
      return LIVE.has(s.phase) ? { ...s, error: e.message, again: null } : s;
    case 'retry':
      return s.phase === 'listening' && s.again ? { ...s, phase: 'thinking', since: s.sec, error: null, again: null } : s;
    case 'dismiss':
      return { ...s, error: null, again: null };
    case 'toggle_mute':
      return { ...s, muted: !s.muted, heard: '' };
    case 'tick':
      return LIVE.has(s.phase) ? { ...s, sec: s.sec + 1 } : s;
    case 'decline':
      return s.phase === 'ringing' ? { ...s, phase: 'ended' } : s;
    case 'end':
      return s.phase === 'idle' || s.phase === 'ended' ? s : { ...s, phase: 'ended' };
    case 'reset':
      return initialCallState();
  }
}

/** Longest piece handed to the speech engine at once; shorter pieces start sooner and stop faster. */
export const MAX_SPOKEN_CHUNK = 220;

const ABBREVIATIONS = new Set([
  'np.', 'itd.', 'itp.', 'tj.', 'tzn.', 'm.in.', 'ok.', 'dr.', 'prof.', 'ul.', 'godz.', 'tys.', 'mln.',
  'wg.', 'jw.', 'pt.', 'str.', 'nr.', 'al.', 'por.', 'zob.', 'św.', 'inż.', 'mgr.', 'im.', 'ang.',
]);

/** Markdown and code do not belong in a voice. */
function toSpeakable(text: string): string {
  const lines = text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/\r?\n/)
    .map((raw) => {
      let line = raw.trim();
      const structural = /^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/.test(line);
      line = line.replace(/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '');
      line = line
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/`([^`]*)`/g, '$1')
        .replace(/(\*\*|__)(.*?)\1/g, '$2')
        .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=\s|[.,!?]|$)/g, '$1$2')
        .trim();
      if (structural && line && !/[.!?…:;]$/.test(line)) line += '.';
      return line;
    })
    .filter(Boolean);
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

function cutLong(sentence: string): string[] {
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > MAX_SPOKEN_CHUNK) {
    let at = rest.lastIndexOf(' ', MAX_SPOKEN_CHUNK);
    if (at <= 0) at = MAX_SPOKEN_CHUNK;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** The reply as pieces to speak one after another, each at most `MAX_SPOKEN_CHUNK` long. */
export function splitSentences(text: string): string[] {
  const clean = toSpeakable(text);
  if (!clean) return [];
  const sentences: string[] = [];
  let start = 0;
  const end = /[.!?…]+(?=\s|$)/g;
  let m: RegExpExecArray | null;
  while ((m = end.exec(clean))) {
    const stop = m.index + m[0].length;
    const token = clean.slice(start, stop).split(' ').pop()!.toLowerCase();
    if (m[0] === '.' && ABBREVIATIONS.has(token) && stop < clean.length) continue;
    sentences.push(clean.slice(start, stop).trim());
    start = stop;
  }
  if (start < clean.length) sentences.push(clean.slice(start).trim());
  return sentences.filter(Boolean).flatMap(cutLong);
}

export const POLL_BASE_MS = 3000;
export const POLL_MAX_MS = 30_000;
const POLL_BACKGROUND_FACTOR = 3;

/** Delay before the next `pendingCalls` poll: base when healthy, doubling per failure, slower in the background. */
export function nextPollDelay(failures: number, opts: { background?: boolean } = {}): number {
  const base = POLL_BASE_MS * (opts.background ? POLL_BACKGROUND_FACTOR : 1);
  return Math.min(POLL_MAX_MS, base * 2 ** Math.min(failures, 10));
}

export const CALL_NOTIFICATION_KIND = 'incoming-call';

export function callNotificationId(ringId: string): string {
  return `${CALL_NOTIFICATION_KIND}:${ringId}`;
}

/** The ring id a tapped notification belongs to, null when it is some other notification. */
export function ringIdFromNotificationData(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  return d.kind === CALL_NOTIFICATION_KIND && typeof d.ringId === 'string' && d.ringId ? d.ringId : null;
}

/** `callSay` waits at most this many extra rounds for a turn that outlasts one request. */
export const MAX_TURN_WAITS = 8;

/** The call of a running session: a job goes on after hanging up, and the session calls back with the result. */
export function callsBack(callId: string): boolean {
  return callId.startsWith('agent-call-');
}

function errorCode(e: unknown): unknown {
  return typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
}

/**
 * The turn was accepted and is still running (the desktop timed the wait out, or another
 * request is already collecting it): ask again with empty text to collect its reply.
 * `busy` is not in this list: it means the new text was refused.
 */
export function isTurnTimeout(e: unknown): boolean {
  const code = errorCode(e);
  return code === 'timeout' || code === 'collecting';
}

/** The desktop refused the words before starting a turn (the previous turn is still running). */
export function isNotAdmitted(e: unknown): boolean {
  return errorCode(e) === 'busy';
}

/** The call is gone or this phone may no longer use it: listening must stop. */
export function isFatalCallError(e: unknown): boolean {
  const code = errorCode(e);
  return (
    code === 'no_call' ||
    code === 'forbidden' ||
    code === 'unauthorized' ||
    code === 'not_paired' ||
    code === 'stopped'
  );
}

/** One ringing occurrence: a desktop may reuse an id, never an id with the same start time. */
export function ringKey(r: { id: string; ts?: number }): string {
  return `${r.id}@${r.ts ?? 0}`;
}

/** Remembers the rings already shown, bounded so a long-running app does not grow without end. */
export function rememberRing(seen: Set<string>, key: string, max = 64): void {
  seen.delete(key);
  seen.add(key);
  while (seen.size > max) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}
