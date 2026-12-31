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
  /** True when this bot does not yet have remembered OpenAI consent (`botCallOpenai`) and either its model or call voice uses OpenAI. */
  botOpenaiConsentNeeded?: boolean;
  /** True when the bot's own model may send words to OpenAI (false: local computer voice can answer without OpenAI consent). */
  botWordsNeedOpenai?: boolean;
}

export interface CallVoiceRoute {
  engine: 'codex' | 'codex_stt' | 'local' | 'phone';
  reason: string | null;
  resetAt?: number | null;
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
  failure: 'mic' | 'offline' | 'openai_consent' | null;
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
  /** Capabilities announced by the desktop (e.g. `['progress']`). Empty on older Desks. */
  can: string[];
  /** What the computer is doing right now during `thinking`, null when unknown or on older Desks. */
  activity: string | null;
  /** The agent's reply is currently being spoken while the turn is still streaming. */
  streaming: boolean;
  /** Id of the in-progress agent line being updated by streaming `progress` updates. */
  streamLineId: string | null;
  /** Quiet one-line hint when the desktop's Desk is too old for live audio (`old_desk`). */
  voiceNotice: 'old_desk' | null;
  /** Which voice engine currently carries the call and why when on fallback. */
  voiceRoute: CallVoiceRoute | null;
}

export type CallEvent =
  | { type: 'ring'; ring: PendingRing | null }
  | { type: 'ring_gone'; id: string }
  | { type: 'answer' }
  | { type: 'connected'; callId: string; greeting: string | null; can?: string[]; voiceNotice?: 'old_desk' | null }
  | { type: 'heard'; text: string; typed?: boolean; fromStream?: boolean }
  | { type: 'interim'; text: string }
  | { type: 'typing'; on: boolean }
  | { type: 'progress'; activity?: string | null; text?: string | null; speaking?: boolean; thinking?: boolean }
  | { type: 'speaking' }
  | { type: 'voice_route'; route: CallVoiceRoute | null }
  | { type: 'reply'; text: string }
  /** The rest of an answer the user talked over: it only completes its line. */
  | { type: 'late_reply'; lineId: string; text: string }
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
  return {
    phase: 'idle', ring: null, callId: null, lines: [], muted: false, sec: 0, error: null, again: null,
    failure: null, typing: false, heard: '', cut: false, since: 0, seq: 0,
    can: [], activity: null, streaming: false, streamLineId: null, voiceNotice: null, voiceRoute: null,
  };
}

const LIVE: ReadonlySet<CallPhase> = new Set(['listening', 'thinking', 'speaking']);

function withLine(s: CallState, who: 'a' | 'u', text: string): CallState {
  return { ...s, seq: s.seq + 1, lines: [...s.lines, { id: `cl-${s.seq + 1}`, who, text }] };
}

function upsertStreamLine(s: CallState, text: string): CallState {
  if (s.streamLineId) {
    const idx = s.lines.findIndex((l) => l.id === s.streamLineId);
    if (idx >= 0) {
      if (s.lines[idx].text === text) return s;
      const lines = s.lines.slice();
      lines[idx] = { ...lines[idx], text };
      return { ...s, lines };
    }
  }
  const id = `cl-${s.seq + 1}`;
  return { ...s, seq: s.seq + 1, streamLineId: id, lines: [...s.lines, { id, who: 'a', text }] };
}

export function callReducer(s: CallState, e: CallEvent): CallState {
  switch (e.type) {
    case 'ring':
      return s.phase === 'idle' ? { ...s, phase: 'ringing', ring: e.ring } : s;
    case 'ring_gone':
      if (s.phase === 'ringing' && s.ring?.id === e.id) return { ...s, phase: 'ended' };
      if (s.phase === 'ended' && s.failure === 'openai_consent' && s.ring?.id === e.id) {
        return { ...s, failure: null, error: null, ring: null };
      }
      return s;
    case 'answer':
      if (s.phase === 'ringing') return { ...s, phase: 'connecting', error: null, failure: null, voiceRoute: null };
      if (s.phase === 'ended' && s.failure === 'openai_consent' && s.ring) {
        return { ...s, phase: 'connecting', error: null, failure: null, voiceRoute: null };
      }
      return s;
    case 'connected': {
      if (s.phase !== 'connecting') return s;
      const greeting = e.greeting?.trim() ?? '';
      const next: CallState = {
        ...s,
        callId: e.callId,
        error: null,
        can: e.can ?? [],
        activity: null,
        streaming: false,
        streamLineId: null,
        voiceNotice: e.voiceNotice ?? null,
        voiceRoute: e.voiceNotice === 'old_desk'
          ? { engine: 'phone', reason: 'old_desk' }
          : e.can?.includes('reverb_missing') && !e.can.includes('audio')
            ? { engine: 'phone', reason: 'reverb_missing' }
            : null,
      };
      return greeting
        ? { ...withLine(next, 'a', greeting), phase: 'speaking' }
        : { ...next, phase: 'listening' };
    }
    case 'heard': {
      const text = e.text.trim();
      if (!text) return s;
      // In ChatGPT WebRTC, UserTurnDone transcription can arrive right after the assistant already began speaking.
      // Keep the user's line in the transcript without kicking the live speaking state back to thinking.
      if (e.fromStream && s.phase === 'speaking') {
        return { ...withLine(s, 'u', text), heard: '' };
      }
      // Written words are sent whatever the microphone does.
      if (s.phase !== 'listening' || (!e.typed && (s.muted || s.typing))) return s;
      return {
        ...withLine(s, 'u', text),
        phase: 'thinking', since: s.sec, error: null, again: null, heard: '', cut: false,
        activity: null, streaming: false, streamLineId: null,
      };
    }
    case 'interim':
      return s.phase === 'listening' && !s.muted && !s.typing ? { ...s, heard: e.text.trim() } : s;
    case 'typing': {
      const next = { ...s, typing: e.on, heard: '' };
      // Whoever writes does not want to be read to.
      if (e.on && s.phase === 'speaking') {
        return { ...next, phase: s.working || s.streaming ? 'thinking' : 'listening', streaming: false };
      }
      return next;
    }
    case 'progress': {
      if (!LIVE.has(s.phase)) return s;
      const activity = e.activity !== undefined ? (e.activity?.trim() || null) : s.activity;
      if (e.thinking && activity && !s.streaming) {
        return { ...s, phase: 'thinking', activity, working: false };
      }
      if (s.phase !== 'thinking' && !s.streaming && !s.working && !s.streamLineId) return s;
      const partial = e.text?.trim() ?? '';
      let next: CallState = activity === s.activity ? s : { ...s, activity };
      if (partial) next = upsertStreamLine(next, partial);
      if (e.speaking && !next.typing && !next.cut) {
        return { ...next, phase: 'speaking', streaming: true, working: false };
      }
      return next;
    }
    case 'speaking':
      if (!LIVE.has(s.phase) || s.typing) return s;
      return { ...s, phase: 'speaking', working: false, heard: '' };
    case 'voice_route':
      return LIVE.has(s.phase) || s.phase === 'connecting' ? { ...s, voiceRoute: e.route } : s;
    case 'reply': {
      const inTurn = s.phase === 'thinking' || !!s.working || s.streaming || s.streamLineId !== null;
      if (!inTurn) return s;
      const text = e.text.trim();
      const base: CallState = { ...s, working: false, activity: null, streaming: false };
      // User already interrupted streaming speech: keep the full final answer on screen and stay listening.
      if (s.phase === 'listening' && s.cut && s.streamLineId) {
        const updated = text ? upsertStreamLine(base, text) : base;
        return { ...updated, streamLineId: null, phase: 'listening' };
      }
      if (!text) return { ...base, streamLineId: null, phase: 'listening' };
      if (s.streamLineId) {
        return { ...upsertStreamLine(base, text), streamLineId: null, phase: 'speaking' };
      }
      return { ...withLine(base, 'a', text), streamLineId: null, phase: 'speaking' };
    }
    case 'late_reply': {
      const text = e.text.trim();
      if (!text) return s;
      return { ...s, lines: s.lines.map((l) => (l.id === e.lineId ? { ...l, text } : l)) };
    }
    case 'working':
      return s.phase === 'thinking' ? { ...withLine(s, 'a', e.text), phase: 'speaking', working: true } : s;
    case 'spoken':
    case 'barge_in': {
      if (s.phase !== 'speaking') return s;
      const cut = e.type === 'barge_in';
      return {
        ...s,
        phase: s.working ? 'thinking' : 'listening',
        streaming: false,
        cut,
      };
    }
    case 'fail': {
      if (s.working) return callReducer({ ...s, phase: 'thinking', working: false }, e);
      const why = { error: e.message, again: e.again ?? null, failure: e.failure ?? null, heard: '', activity: null, streaming: false, streamLineId: null };
      if (s.phase === 'connecting' || (e.fatal && LIVE.has(s.phase))) return { ...s, ...why, phase: 'ended' };
      if (!LIVE.has(s.phase)) return s;
      return { ...s, ...why, phase: s.phase === 'thinking' || s.streaming ? 'listening' : s.phase };
    }
    case 'note':
      return LIVE.has(s.phase) ? { ...s, error: e.message, again: null } : s;
    case 'retry':
      return s.phase === 'listening' && s.again
        ? { ...s, phase: 'thinking', since: s.sec, error: null, again: null, activity: null, streaming: false, streamLineId: null }
        : s;
    case 'dismiss':
      return { ...s, error: null, again: null };
    case 'toggle_mute':
      return { ...s, muted: !s.muted, heard: '' };
    case 'tick':
      return LIVE.has(s.phase) ? { ...s, sec: s.sec + 1 } : s;
    case 'decline':
      if (s.phase === 'ringing') return { ...s, phase: 'ended' };
      if (s.phase === 'ended' && s.failure === 'openai_consent') {
        return { ...s, failure: null, error: null, ring: null };
      }
      return s;
    case 'end':
      return s.phase === 'idle' || s.phase === 'ended' ? s : { ...s, phase: 'ended', error: null, again: null, failure: null, activity: null, streaming: false, streamLineId: null, voiceNotice: null, voiceRoute: null };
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

/**
 * Extracts chunks ready to be spoken aloud. When `final` is false (streaming), only sentences
 * whose boundary is already confirmed by following whitespace (and outside unclosed code blocks)
 * are returned so words like `app.tsx`, `1.2`, or `np.` are never split prematurely.
 */
export function extractSpokenChunks(text: string, final: boolean): string[] {
  if (final) return splitSentences(text);
  // Drop any unclosed fenced code block at the tail.
  let safe = text;
  const fences = [...text.matchAll(/```/g)];
  if (fences.length % 2 === 1) safe = text.slice(0, fences.at(-1)!.index);
  // Mask closed code blocks with spaces of equal length so punctuation inside them is ignored.
  const masked = safe.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length));
  let cut = 0;
  const end = /[.!?…]+(?=\s)/g;
  let m: RegExpExecArray | null;
  while ((m = end.exec(masked))) {
    const stop = m.index + m[0].length;
    const before = masked.slice(0, stop);
    const token = before.split(/\s+/).pop()!.toLowerCase();
    if (m[0] === '.' && ABBREVIATIONS.has(token)) continue;
    // Skip numbered list markers like `1. ` at the start of a line.
    if (m[0] === '.' && /(?:^|\n)[ \t]*\d+\.$/.test(before)) continue;
    cut = stop;
  }
  // A completed markdown heading or list line ending in newline is also a stable spoken sentence.
  const lineEnd = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]+|[-*+][ \t]+|\d+[.)][ \t]+|>[ \t]*)[^\n]+\n/g;
  while ((m = lineEnd.exec(masked))) {
    const stop = m.index + m[0].length;
    if (stop > cut) cut = stop;
  }
  if (cut <= 0) return [];
  return splitSentences(safe.slice(0, cut));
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

/**
 * What the service of Android adds to the link of a notification: the computer it is from and its kind
 * (`&pc=<node>&kind=<kind>` at the end). `rest` is the link as it was before several computers.
 */
export function parseNoticeUrl(url: string | null | undefined): { rest: string | null; pc: string | null; kind: string } {
  const found = url?.match(/^(desk:\/\/.*?)[?&]pc=([0-9a-zA-Z]{1,64})(?:&kind=([a-z-]{1,32}))?$/);
  return found ? { rest: found[1], pc: found[2], kind: (found[3] ?? '').replace(/^desk-/, '') } : { rest: url ?? null, pc: null, kind: '' };
}

/** Extracts the target conversation key from a `desk://open?chat=<chat>` notification deep link. */
export function parseDeskOpenChatUrl(url: string | null | undefined): string | null {
  if (!url || !url.startsWith('desk://open?chat=')) return null;
  try {
    const chat = decodeURIComponent(url.slice('desk://open?chat='.length)).trim();
    if (!chat || chat.length > 200 || /[\x00-\x1f\x7f]/.test(chat)) return null;
    return chat;
  } catch {
    return null;
  }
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

/** True when the desktop refused a bot call specifically because the bot does not yet have OpenAI consent (`botCallOpenai`). */
export function isBotOpenaiConsentError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  if (!msg) return false;
  return /openai/i.test(msg) && /(zgod|consent)/i.test(msg);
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

interface EchoToken {
  norm: string;
  fold: string;
  start: number;
  end: number;
}

function foldDiacritics(word: string): string {
  return word
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/\p{Diacritic}+/gu, '');
}

function tokenizeEchoWords(text: string): EchoToken[] {
  const out: EchoToken[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const norm = m[0].toLocaleLowerCase('pl');
    out.push({ norm, fold: foldDiacritics(norm), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** True when two words are at most 1 single-character edit (insert, delete, substitute) apart. */
function withinEditDistance1(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      if (++diffs > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else {
        i++;
        j++;
      }
    }
  }
  return diffs + (la - i) + (lb - j) <= 1;
}

/**
 * Fuzzy token equality for ASR echo matching: handles Polish/English diacritic slips,
 * inflected or clipped word endings (shared >=4-char stem with <=3-char length delta),
 * and single-character ASR misrecognitions.
 */
function tokensLooselyMatch(a: EchoToken, b: EchoToken): boolean {
  if (a.norm === b.norm || a.fold === b.fold) return true;
  const fa = a.fold;
  const fb = b.fold;
  const minLen = Math.min(fa.length, fb.length);
  const maxLen = Math.max(fa.length, fb.length);
  if (minLen >= 4) {
    if (maxLen - minLen <= 3 && fa.slice(0, 4) === fb.slice(0, 4)) return true;
    if (minLen >= 6 && fa.slice(0, 6) === fb.slice(0, 6)) return true;
    if (withinEditDistance1(fa, fb)) return true;
  }
  return false;
}

/** Words that open a genuine user reply/interruption even when the user repeats Desk's topic words. */
const USER_INTENT_STARTERS = new Set([
  'nie', 'tak', 'czekaj', 'stop', 'dobrze', 'dobra', 'ok', 'okej', 'hej', 'halo',
  'no', 'yes', 'wait', 'hold', 'okay', 'sure', 'actually',
]);

/** Longest prefix length of `heard` that loosely matches a contiguous slice of `spoken`. */
function matchingPrefixLen(heard: EchoToken[], spoken: EchoToken[], minStart: number, mustReachEnd: boolean): number {
  let best = 0;
  for (let i = minStart; i < spoken.length; i++) {
    let k = 0;
    while (k < heard.length && i + k < spoken.length && tokensLooselyMatch(heard[k], spoken[i + k])) {
      k++;
    }
    if (k > best && (!mustReachEnd || i + k >= spoken.length - 1)) {
      best = k;
    }
  }
  return best;
}

/** Fraction of `heard` tokens loosely appearing in `spoken` in the same relative order. */
function orderedOverlapRatio(heard: EchoToken[], spoken: EchoToken[]): number {
  if (heard.length === 0 || spoken.length === 0) return 0;
  let pos = 0;
  let matched = 0;
  for (const h of heard) {
    for (let i = pos; i < spoken.length; i++) {
      if (tokensLooselyMatch(h, spoken[i])) {
        matched++;
        pos = i + 1;
        break;
      }
    }
  }
  return matched / heard.length;
}

/** Fraction of `heard` tokens loosely matching any token in `spoken` (catches merged/reordered sentences). */
function bagOverlapRatio(heard: EchoToken[], spoken: EchoToken[]): number {
  if (heard.length === 0 || spoken.length === 0) return 0;
  let matched = 0;
  for (const h of heard) {
    if (spoken.some((s) => tokensLooselyMatch(h, s))) matched++;
  }
  return matched / heard.length;
}

function sliceAfterPrefix(text: string, tokens: EchoToken[], dropCount: number): string {
  if (dropCount <= 0) return text.trim();
  if (dropCount >= tokens.length) return '';
  return text.slice(tokens[dropCount].start).replace(/^[\s,.;:!?…–—-]+/u, '').trim();
}

export interface EchoFilterOptions {
  /** True while Desk is actively speaking; false during the brief post-speech echo window. */
  speaking: boolean;
  /** True when the current recognition session already started hearing audio while Desk was speaking. */
  startedWhileSpeaking?: boolean;
}

/**
 * Strips acoustic loudspeaker echo of Desk's own TTS reply from recognized speech while preserving
 * the user's real words (including short answers like "tak"/"nie" right after a question and mixed
 * utterances where an echo tail precedes the user's words). Returns `""` when the entire utterance
 * is self-echo.
 */
export function stripSelfEcho(heard: string, spoken: string, opts: EchoFilterOptions): string {
  const trimmed = heard.trim();
  if (!trimmed || !spoken.trim()) return trimmed;
  const heardTokens = tokenizeEchoWords(trimmed);
  const spokenTokens = tokenizeEchoWords(spoken);
  if (heardTokens.length === 0 || spokenTokens.length === 0) return trimmed;

  const startsWithNovelIntent =
    USER_INTENT_STARTERS.has(heardTokens[0].fold) &&
    !spokenTokens.some((s) => tokensLooselyMatch(heardTokens[0], s));

  if (!opts.speaking) {
    // After Desk stops speaking, never reject short user answers ("tak", "nie", "dobrze", option words).
    // 1) Strip a leading echo matching the ending tail of what Desk just said (>= 3 consecutive tail words,
    //    or >= 2 when the utterance already began while Desk spoke), keeping genuinely new user words after it.
    const minTailWords = opts.startedWhileSpeaking ? 2 : 3;
    const tailStart = Math.max(0, spokenTokens.length - Math.max(12, heardTokens.length + 4));
    const prefix = matchingPrefixLen(heardTokens, spokenTokens, tailStart, true);
    if (prefix >= minTailWords) {
      const rest = sliceAfterPrefix(trimmed, heardTokens, prefix);
      if (!rest) return '';
      const restTokens = tokenizeEchoWords(rest);
      if (restTokens.length > 0 && orderedOverlapRatio(restTokens, spokenTokens) >= 0.75) {
        return '';
      }
      return rest;
    }
    // 2) Reject delayed, garbled or merged multi-word echo (>= 3 words) that doesn't start with a novel intent word.
    if (
      !startsWithNovelIntent &&
      heardTokens.length >= 3 &&
      (orderedOverlapRatio(heardTokens, spokenTokens) >= 0.6 ||
        (heardTokens.length >= 4 && bagOverlapRatio(heardTokens, spokenTokens) >= 0.65))
    ) {
      return '';
    }
    return trimmed;
  }

  // While Desk is actively speaking:
  // 1) A single word loosely matching a word Desk is speaking is likely an early echo fragment.
  if (heardTokens.length === 1) {
    return spokenTokens.some((s) => tokensLooselyMatch(heardTokens[0], s)) ? '' : trimmed;
  }

  // 2) Strip any leading contiguous echo run of >= 2 words from anywhere in spoken text;
  //    if the remainder is also echo (e.g. ASR dropped "and"), drop the whole thing;
  //    otherwise keep only the user's new words.
  const prefix = matchingPrefixLen(heardTokens, spokenTokens, 0, false);
  if (prefix >= 2) {
    const rest = sliceAfterPrefix(trimmed, heardTokens, prefix);
    if (!rest) return '';
    const restTokens = tokenizeEchoWords(rest);
    if (restTokens.length > 0 && orderedOverlapRatio(restTokens, spokenTokens) >= 0.75) {
      return '';
    }
    return rest;
  }

  // 3) Reject garbled/clipped/merged echo (>= 3 words) unless the user clearly opened with a novel intent word
  //    (e.g. "Nie, zapisz zmiany w pliku ustawień").
  if (
    !startsWithNovelIntent &&
    heardTokens.length >= 3 &&
    (orderedOverlapRatio(heardTokens, spokenTokens) >= 0.6 ||
      (heardTokens.length >= 4 && bagOverlapRatio(heardTokens, spokenTokens) >= 0.65))
  ) {
    return '';
  }

  return trimmed;
}

/**
 * Convenience predicate: true when `stripSelfEcho` leaves no user words.
 */
export function isLikelySelfEcho(
  heard: string,
  spoken: string,
  opts: EchoFilterOptions = { speaking: true },
): boolean {
  return heard.trim().length > 0 && stripSelfEcho(heard, spoken, opts) === '';
}
