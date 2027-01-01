/**
 * 1:1 TypeScript implementation of the Garmin BLE wire contract (`apps/garmin/PROTOCOL.md`).
 *
 * Security invariant: the protocol intentionally has NO message type to approve or reject
 * `ConsentCard` permission requests. Any watch packet attempting to carry approval/consent
 * decisions is rejected as `CONSENT_FORBIDDEN`.
 */

export const GARMIN_PROTOCOL_VERSION = 1;
export const GARMIN_CHUNK_BYTES = 448;
export const GARMIN_MAX_AUDIO_MS = 20_000;
/** Covers 20 s of 16 kHz 4-bit IMA ADPCM (~164 KB including frame headers) while bounding RAM. */
export const GARMIN_MAX_AUDIO_BYTES = 168_000;
export const GARMIN_MAX_CHUNKS = Math.ceil(GARMIN_MAX_AUDIO_BYTES / GARMIN_CHUNK_BYTES);
export const GARMIN_MAX_COMPUTERS = 10;
export const GARMIN_MAX_ST_BYTES = 450;
export const GARMIN_MAX_COMPUTER_NAME_CHARS = 20;
export const GARMIN_MAX_COMPUTER_META_CHARS = 24;
export const GARMIN_MAX_PROGRESS_TEXT_CHARS = 60;
export const GARMIN_MAX_HEARD_TEXT_CHARS = 80;
export const GARMIN_MAX_REPLY_BYTES = 220;
export const GARMIN_SHORT_ID_LEN = 8;
export const GARMIN_SESSION_TIMEOUT_MS = 15_000;

export type GarminAudioFormat = 'opus' | 'adpcm';
export type GarminSampleRate = 8000 | 16000;

export const GARMIN_BRAND_COLORS = [
  'claude',
  'gemini',
  'antigravity',
  'codex',
  'grok',
  'cursor',
  'mistral',
  'amp',
  'desk',
] as const;

export type GarminBrandColor = (typeof GARMIN_BRAND_COLORS)[number];

export type GarminErrorCode =
  | 'BLE_NO_PHONE'
  | 'IOS_APP_SUSPENDED'
  | 'IROH_UNREACHABLE'
  | 'PC_LOCKED'
  | 'PC_UNKNOWN'
  | 'STT_EMPTY'
  | 'AUDIO_TOO_LARGE'
  | 'AUDIO_TOO_LONG'
  | 'CHUNK_MISSING'
  | 'SESSION_TIMEOUT'
  | 'CONSENT_FORBIDDEN'
  | 'PROTOCOL_ERROR'
  | 'AGENT_ERROR';

// ---------------------------------------------------------------------------
// Watch -> Phone messages
// ---------------------------------------------------------------------------

export interface WatchHelloMessage {
  t: 'hi';
  v: number;
  cap: string[];
  src: 'garmin';
}

export interface WatchBeginMessage {
  t: 'b';
  s: string;
  c: string;
  f: GarminAudioFormat;
  sr: GarminSampleRate;
  dst: 'voice';
}

export interface WatchDataMessage {
  t: 'd';
  s: string;
  i: number;
  b: Uint8Array;
}

export interface WatchEndMessage {
  t: 'e';
  s: string;
  n: number;
  ms: number;
}

export interface WatchCancelMessage {
  t: 'x';
  s: string;
}

export type WatchToPhoneMessage =
  | WatchHelloMessage
  | WatchBeginMessage
  | WatchDataMessage
  | WatchEndMessage
  | WatchCancelMessage;

// ---------------------------------------------------------------------------
// Phone -> Watch messages
// ---------------------------------------------------------------------------

export type GarminComputerTuple =
  | [shortId: string, name: string, online: 0 | 1, working: number]
  | [shortId: string, name: string, online: 0 | 1, working: number, meta: string];

export interface PhoneComputerListMessage {
  t: 'st';
  a: number;
  p: GarminComputerTuple[];
}

export interface PhoneAckMessage {
  t: 'k';
  s: string;
  i: number;
}

export interface PhoneProgressMessage {
  t: 'pr';
  s: string;
  ph: 'stt' | 'agent';
  tx?: string;
}

export interface PhoneReplyMessage {
  t: 'ok';
  s: string;
  ag: string;
  cl: GarminBrandColor;
  hd?: string;
  tx: string;
  tr: 0 | 1;
  ap: 0 | 1;
}

export interface PhoneErrorMessage {
  t: 'er';
  s: string;
  cd: GarminErrorCode;
  tx: string;
}

export type PhoneToWatchMessage =
  | PhoneComputerListMessage
  | PhoneAckMessage
  | PhoneProgressMessage
  | PhoneReplyMessage
  | PhoneErrorMessage;

// ---------------------------------------------------------------------------
// UTF-8, Base64, and truncation helpers (runtime-agnostic: Hermes + Node)
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();

export function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).byteLength;
}

export function truncateChars(str: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const clean = str.replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  if (maxChars === 1) return '…';
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

/**
 * Truncates text so its UTF-8 encoding never exceeds `maxBytes`, never splitting a multi-byte
 * character or surrogate pair. Appends `'…'` when truncated.
 */
export function truncateUtf8Bytes(str: string, maxBytes: number): { text: string; truncated: boolean } {
  const clean = str.replace(/\s+/g, ' ').trim();
  if (maxBytes <= 0) return { text: '', truncated: clean.length > 0 };
  if (utf8ByteLength(clean) <= maxBytes) {
    return { text: clean, truncated: false };
  }
  const ellipsis = '…';
  const ellipsisBytes = utf8ByteLength(ellipsis); // 3
  if (maxBytes <= ellipsisBytes) {
    return { text: '', truncated: true };
  }
  const budget = maxBytes - ellipsisBytes;
  const chars = Array.from(clean);
  let out = '';
  let used = 0;
  for (const ch of chars) {
    const chBytes = utf8ByteLength(ch);
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return { text: `${out.trimEnd()}${ellipsis}`, truncated: true };
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    table[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_ALPHABET[(triple >> 18) & 0x3f];
    out += B64_ALPHABET[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? B64_ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

export function decodeBase64(input: string): Uint8Array | null {
  const clean = input.replace(/[\r\n\s]/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) return null;
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  const outLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    const v0 = c0 < 128 ? B64_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? B64_LOOKUP[c1]! : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2]! : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3]! : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
    if ((c2 === 61 || c3 === 61) && i + 4 !== clean.length) return null;
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outPos < outLen) out[outPos++] = (triple >> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (triple >> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = triple & 0xff;
  }
  return out;
}

export function normalizeBrandColor(raw: string | undefined): GarminBrandColor {
  if (!raw) return 'desk';
  const low = raw.trim().toLowerCase();
  if ((GARMIN_BRAND_COLORS as readonly string[]).includes(low)) {
    return low as GarminBrandColor;
  }
  if (low.includes('claude')) return 'claude';
  if (low.includes('gemini')) return 'gemini';
  if (low.includes('antigravity') || low.includes('agy')) return 'antigravity';
  if (low.includes('codex') || low.includes('openai')) return 'codex';
  if (low.includes('grok')) return 'grok';
  if (low.includes('cursor')) return 'cursor';
  if (low.includes('mistral')) return 'mistral';
  if (low.includes('amp')) return 'amp';
  return 'desk';
}

// ---------------------------------------------------------------------------
// Inbound message parsing & hard consent-approval guard
// ---------------------------------------------------------------------------

const FORBIDDEN_CONSENT_TYPES = new Set([
  'answer',
  'approve',
  'approval',
  'allow',
  'deny',
  'reject',
  'consent',
  'permission',
  'answerpermission',
  'answer_permission',
  'grant',
  'decide',
  'confirm_consent',
]);

const FORBIDDEN_CONSENT_KEYS = new Set([
  'allow',
  'approve',
  'approval',
  'consent',
  'permission',
  'permissionId',
  'requestId',
  'answerPermission',
  'always',
]);

export type ParseWatchResult =
  | { ok: true; message: WatchToPhoneMessage }
  | { ok: false; code: 'CONSENT_FORBIDDEN' | 'PROTOCOL_ERROR'; sessionId: string; detail: string };

function decodeBinaryField(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) {
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const n = raw[i];
      if (typeof n !== 'number' || !Number.isInteger(n) || n < -128 || n > 255) return null;
      out[i] = n & 0xff;
    }
    return out;
  }
  if (typeof raw === 'string') {
    return decodeBase64(raw);
  }
  if (raw && typeof raw === 'object' && 'b64' in raw && typeof (raw as { b64?: unknown }).b64 === 'string') {
    return decodeBase64((raw as { b64: string }).b64);
  }
  return null;
}

function isNonEmptySessionId(val: unknown): val is string {
  return typeof val === 'string' && val.length > 0 && val.length <= 32;
}

function containsForbiddenConsentKey(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_CONSENT_KEYS.has(key)) return true;
  }
  return false;
}

/**
 * Strictly validates a raw dictionary received from the Garmin watch.
 * Rejects any consent/approval payload before it can ever reach application logic.
 */
export function parseWatchMessage(raw: unknown): ParseWatchResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: 'Expected object message' };
  }
  const obj = raw as Record<string, unknown>;
  const sessionId = typeof obj.s === 'string' ? obj.s : '';
  const typeRaw = obj.t;
  if (typeof typeRaw !== 'string' || typeRaw.length === 0) {
    return { ok: false, code: 'PROTOCOL_ERROR', sessionId, detail: 'Missing message type' };
  }

  if (FORBIDDEN_CONSENT_TYPES.has(typeRaw.toLowerCase()) || containsForbiddenConsentKey(obj)) {
    return {
      ok: false,
      code: 'CONSENT_FORBIDDEN',
      sessionId,
      detail: 'Zgody można zatwierdzać wyłącznie w telefonie.',
    };
  }

  switch (typeRaw) {
    case 'hi': {
      const v = typeof obj.v === 'number' && Number.isInteger(obj.v) ? obj.v : 0;
      if (v !== GARMIN_PROTOCOL_VERSION) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: `Unsupported protocol version ${v}` };
      }
      const cap = Array.isArray(obj.cap) ? obj.cap.filter((c): c is string => typeof c === 'string') : [];
      if (obj.src !== 'garmin') {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: 'Invalid hi.src' };
      }
      return { ok: true, message: { t: 'hi', v, cap, src: 'garmin' } };
    }

    case 'b': {
      if (!isNonEmptySessionId(obj.s)) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: 'Invalid b.s' };
      }
      if (typeof obj.c !== 'string' || obj.c.length > 128) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Invalid b.c' };
      }
      if (obj.f !== 'opus' && obj.f !== 'adpcm') {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Unsupported audio format' };
      }
      if (obj.sr !== 8000 && obj.sr !== 16000) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Unsupported sample rate' };
      }
      if (obj.dst !== 'voice') {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Garmin destination must be voice' };
      }
      return {
        ok: true,
        message: { t: 'b', s: obj.s, c: obj.c, f: obj.f, sr: obj.sr, dst: 'voice' },
      };
    }

    case 'd': {
      if (!isNonEmptySessionId(obj.s)) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: 'Invalid d.s' };
      }
      if (typeof obj.i !== 'number' || !Number.isInteger(obj.i) || obj.i < 0) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Invalid chunk index' };
      }
      const bytes = decodeBinaryField(obj.b);
      if (!bytes) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Invalid binary chunk payload' };
      }
      return { ok: true, message: { t: 'd', s: obj.s, i: obj.i, b: bytes } };
    }

    case 'e': {
      if (!isNonEmptySessionId(obj.s)) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: 'Invalid e.s' };
      }
      if (typeof obj.n !== 'number' || !Number.isInteger(obj.n) || obj.n < 0) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Invalid chunk count' };
      }
      if (typeof obj.ms !== 'number' || !Number.isFinite(obj.ms) || obj.ms < 0) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: obj.s, detail: 'Invalid recording duration' };
      }
      return { ok: true, message: { t: 'e', s: obj.s, n: obj.n, ms: Math.round(obj.ms) } };
    }

    case 'x': {
      if (!isNonEmptySessionId(obj.s)) {
        return { ok: false, code: 'PROTOCOL_ERROR', sessionId: '', detail: 'Invalid x.s' };
      }
      return { ok: true, message: { t: 'x', s: obj.s } };
    }

    default:
      return { ok: false, code: 'PROTOCOL_ERROR', sessionId, detail: `Unknown message type: ${typeRaw}` };
  }
}

// ---------------------------------------------------------------------------
// Outbound message builders (strictly conforming to PROTOCOL.md size limits)
// ---------------------------------------------------------------------------

export function buildAckPacket(sessionId: string, index: number): PhoneAckMessage {
  return { t: 'k', s: sessionId, i: index };
}

export function buildProgressPacket(sessionId: string, phase: 'stt' | 'agent', text?: string): PhoneProgressMessage {
  const clean = text ? truncateChars(text, GARMIN_MAX_PROGRESS_TEXT_CHARS) : '';
  return clean ? { t: 'pr', s: sessionId, ph: phase, tx: clean } : { t: 'pr', s: sessionId, ph: phase };
}

export function buildErrorPacket(sessionId: string, code: GarminErrorCode, message: string): PhoneErrorMessage {
  const { text } = truncateUtf8Bytes(message, GARMIN_MAX_REPLY_BYTES);
  return { t: 'er', s: sessionId, cd: code, tx: text };
}

export interface ReplyPacketInput {
  sessionId: string;
  agentName?: string;
  agentBrand?: string;
  heardText?: string;
  bodyText: string;
  needsApproval?: boolean;
}

export const CONSENT_PHONE_ONLY_MESSAGE =
  'Czeka prośba o zgodę. Otwórz Desk na telefonie — zgody nie można potwierdzić z zegarka.';

export function buildReplyPacket(input: ReplyPacketInput): PhoneReplyMessage {
  const needsApproval = Boolean(input.needsApproval);
  const rawBody = needsApproval
    ? input.bodyText.trim() || CONSENT_PHONE_ONLY_MESSAGE
    : input.bodyText.trim();
  const { text, truncated } = truncateUtf8Bytes(rawBody, GARMIN_MAX_REPLY_BYTES);
  const heard = input.heardText ? truncateChars(input.heardText, GARMIN_MAX_HEARD_TEXT_CHARS) : '';
  return {
    t: 'ok',
    s: input.sessionId,
    ag: truncateChars(input.agentName || 'Desk', 20) || 'Desk',
    cl: normalizeBrandColor(input.agentBrand ?? input.agentName),
    ...(heard ? { hd: heard } : {}),
    tx: text,
    tr: truncated ? 1 : 0,
    ap: needsApproval ? 1 : 0,
  };
}

export interface ComputerListSnapshotEntry {
  shortId: string;
  name: string;
  online: boolean;
  working: number;
  meta?: string;
}

/**
 * Builds the compact `"st"` packet (max 10 entries, serialized UTF-8 < 450 B).
 * Progressively trims optional `meta` and long names if needed to stay under the BLE budget.
 */
export function buildComputerListPacket(
  entries: readonly ComputerListSnapshotEntry[],
  activeIndex: number,
): PhoneComputerListMessage {
  const sliced = entries.slice(0, GARMIN_MAX_COMPUTERS);
  const clampedActive = sliced.length === 0 ? 0 : Math.max(0, Math.min(activeIndex, sliced.length - 1));

  const format = (nameLimit: number, metaLimit: number): PhoneComputerListMessage => ({
    t: 'st',
    a: clampedActive,
    p: sliced.map((entry): GarminComputerTuple => {
      const id = entry.shortId.slice(0, GARMIN_SHORT_ID_LEN);
      const name = truncateChars(entry.name || id, nameLimit) || id;
      const online: 0 | 1 = entry.online ? 1 : 0;
      const working = Math.max(0, Math.floor(entry.working));
      const meta = metaLimit > 0 && entry.meta ? truncateChars(entry.meta, metaLimit) : '';
      return meta ? [id, name, online, working, meta] : [id, name, online, working];
    }),
  });

  const budgets: ReadonlyArray<[nameLimit: number, metaLimit: number]> = [
    [GARMIN_MAX_COMPUTER_NAME_CHARS, GARMIN_MAX_COMPUTER_META_CHARS],
    [16, 12],
    [14, 0],
    [10, 0],
  ];

  for (const [nameLimit, metaLimit] of budgets) {
    const candidate = format(nameLimit, metaLimit);
    if (utf8ByteLength(JSON.stringify(candidate)) < GARMIN_MAX_ST_BYTES) {
      return candidate;
    }
  }
  return format(8, 0);
}
