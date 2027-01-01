import {
  buildAckPacket,
  buildErrorPacket,
  GARMIN_CHUNK_BYTES,
  GARMIN_MAX_AUDIO_BYTES,
  GARMIN_MAX_AUDIO_MS,
  GARMIN_MAX_CHUNKS,
  GARMIN_SESSION_TIMEOUT_MS,
  type GarminAudioFormat,
  type GarminSampleRate,
  type PhoneAckMessage,
  type PhoneErrorMessage,
  type WatchBeginMessage,
  type WatchCancelMessage,
  type WatchDataMessage,
  type WatchEndMessage,
} from './protocol';

export interface ReassemblerTimerAdapter {
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(id: ReturnType<typeof setTimeout>): void;
}

const defaultTimer: ReassemblerTimerAdapter = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

export interface GarminReassemblerOptions {
  maxChunkBytes?: number;
  maxAudioBytes?: number;
  maxAudioMs?: number;
  sessionTimeoutMs?: number;
  timer?: ReassemblerTimerAdapter;
  onTimeout?: (sessionId: string, error: PhoneErrorMessage) => void;
}

export interface AssembledAudioSession {
  sessionId: string;
  computerId: string;
  format: GarminAudioFormat;
  sampleRate: GarminSampleRate;
  destination: 'voice';
  durationMs: number;
  chunkCount: number;
  bytes: Uint8Array;
}

export type ReassemblerResult =
  | { kind: 'ack'; ack: PhoneAckMessage; duplicate: boolean }
  | { kind: 'complete'; ack: PhoneAckMessage; session: AssembledAudioSession }
  | { kind: 'cancelled'; sessionId: string }
  | { kind: 'error'; error: PhoneErrorMessage }
  | { kind: 'ignored' };

interface ActiveSession {
  sessionId: string;
  computerId: string;
  format: GarminAudioFormat;
  sampleRate: GarminSampleRate;
  chunks: Map<number, Uint8Array>;
  totalBytes: number;
  timerId: ReturnType<typeof setTimeout> | null;
}

/**
 * Reassembles sequenced BLE audio chunks (`<= 448 B`) for one active Garmin dictation session:
 * - Buffers chunks by sequence index `i` (supports out-of-order delivery)
 * - Deduplicates retried packets idempotently (re-ACKs without inflating byte count)
 * - Enforces per-chunk byte limit, total payload byte limit, and 20 s duration limit
 * - Expires stalled sessions on idle timeout and releases buffers immediately
 */
export class GarminChunkReassembler {
  private readonly maxChunkBytes: number;
  private readonly maxAudioBytes: number;
  private readonly maxChunks: number;
  private readonly maxAudioMs: number;
  private readonly sessionTimeoutMs: number;
  private readonly timer: ReassemblerTimerAdapter;
  private readonly onTimeout?: (sessionId: string, error: PhoneErrorMessage) => void;

  private active: ActiveSession | null = null;
  private lastCompleted: { sessionId: string; chunkCount: number } | null = null;

  constructor(options: GarminReassemblerOptions = {}) {
    this.maxChunkBytes = options.maxChunkBytes ?? GARMIN_CHUNK_BYTES;
    this.maxAudioBytes = options.maxAudioBytes ?? GARMIN_MAX_AUDIO_BYTES;
    // Allow smaller-than-448 B chunks while bounding Map cardinality against tiny-chunk spam.
    this.maxChunks = Math.max(16, Math.ceil(this.maxAudioBytes / 32), GARMIN_MAX_CHUNKS);
    this.maxAudioMs = options.maxAudioMs ?? GARMIN_MAX_AUDIO_MS;
    this.sessionTimeoutMs = options.sessionTimeoutMs ?? GARMIN_SESSION_TIMEOUT_MS;
    this.timer = options.timer ?? defaultTimer;
    this.onTimeout = options.onTimeout;
  }

  get activeSessionId(): string | null {
    return this.active?.sessionId ?? null;
  }

  handleBegin(msg: WatchBeginMessage): ReassemblerResult {
    // Idempotent retry of `"b"` for the same open session (e.g. watch missed ACK i:-1)
    if (
      this.active &&
      this.active.sessionId === msg.s &&
      this.active.computerId === msg.c &&
      this.active.format === msg.f &&
      this.active.sampleRate === msg.sr
    ) {
      this.armTimeout(this.active);
      return { kind: 'ack', ack: buildAckPacket(msg.s, -1), duplicate: true };
    }

    // Starting a new session discards any abandoned prior transfer buffer.
    this.clearActive();
    this.lastCompleted = null;

    const session: ActiveSession = {
      sessionId: msg.s,
      computerId: msg.c,
      format: msg.f,
      sampleRate: msg.sr,
      chunks: new Map(),
      totalBytes: 0,
      timerId: null,
    };
    this.active = session;
    this.armTimeout(session);
    return { kind: 'ack', ack: buildAckPacket(msg.s, -1), duplicate: false };
  }

  handleData(msg: WatchDataMessage): ReassemblerResult {
    const session = this.active;
    if (!session || session.sessionId !== msg.s) {
      return {
        kind: 'error',
        error: buildErrorPacket(msg.s, 'PROTOCOL_ERROR', 'Brak otwartej sesji dla paczki audio.'),
      };
    }

    if (msg.b.byteLength === 0) {
      this.clearActive();
      return {
        kind: 'error',
        error: buildErrorPacket(msg.s, 'PROTOCOL_ERROR', 'Pusta paczka audio.'),
      };
    }

    if (msg.b.byteLength > this.maxChunkBytes) {
      this.clearActive();
      return {
        kind: 'error',
        error: buildErrorPacket(
          msg.s,
          'AUDIO_TOO_LARGE',
          `Paczka audio przekracza limit ${this.maxChunkBytes} B.`,
        ),
      };
    }

    if (msg.i >= this.maxChunks) {
      this.clearActive();
      return {
        kind: 'error',
        error: buildErrorPacket(msg.s, 'AUDIO_TOO_LARGE', 'Nagranie przekracza maksymalną liczbę paczek.'),
      };
    }

    // Idempotent duplicate chunk: keep original bytes, do not inflate totalBytes, re-ACK.
    if (session.chunks.has(msg.i)) {
      this.armTimeout(session);
      return { kind: 'ack', ack: buildAckPacket(msg.s, msg.i), duplicate: true };
    }

    if (session.totalBytes + msg.b.byteLength > this.maxAudioBytes) {
      this.clearActive();
      return {
        kind: 'error',
        error: buildErrorPacket(msg.s, 'AUDIO_TOO_LARGE', 'Nagranie przekracza limit rozmiaru.'),
      };
    }

    // Copy slice so caller mutations cannot corrupt buffered audio.
    const copy = new Uint8Array(msg.b.byteLength);
    copy.set(msg.b);
    session.chunks.set(msg.i, copy);
    session.totalBytes += copy.byteLength;
    this.armTimeout(session);

    return { kind: 'ack', ack: buildAckPacket(msg.s, msg.i), duplicate: false };
  }

  handleEnd(msg: WatchEndMessage): ReassemblerResult {
    // Idempotent retry of `"e"` when watch missed the final ACK.
    if (!this.active && this.lastCompleted && this.lastCompleted.sessionId === msg.s && this.lastCompleted.chunkCount === msg.n) {
      return { kind: 'ack', ack: buildAckPacket(msg.s, msg.n), duplicate: true };
    }

    const session = this.active;
    if (!session || session.sessionId !== msg.s) {
      return {
        kind: 'error',
        error: buildErrorPacket(msg.s, 'PROTOCOL_ERROR', 'Brak aktywnej sesji do zakończenia.'),
      };
    }

    // Detach timer and active pointer first, then assemble before clearing chunk buffers.
    if (session.timerId !== null) {
      this.timer.clearTimeout(session.timerId);
      session.timerId = null;
    }
    this.active = null;

    if (msg.ms > this.maxAudioMs) {
      session.chunks.clear();
      return {
        kind: 'error',
        error: buildErrorPacket(
          msg.s,
          'AUDIO_TOO_LONG',
          `Nagranie przekracza limit ${Math.round(this.maxAudioMs / 1000)} s.`,
        ),
      };
    }

    if (msg.n === 0 || session.totalBytes === 0) {
      session.chunks.clear();
      return {
        kind: 'error',
        error: buildErrorPacket(msg.s, 'STT_EMPTY', 'Nagranie jest puste.'),
      };
    }

    if (session.chunks.size !== msg.n) {
      const receivedCount = session.chunks.size;
      session.chunks.clear();
      return {
        kind: 'error',
        error: buildErrorPacket(
          msg.s,
          'CHUNK_MISSING',
          `Odebrano ${receivedCount} z ${msg.n} paczek audio.`,
        ),
      };
    }

    const assembled = new Uint8Array(session.totalBytes);
    let offset = 0;
    for (let seq = 0; seq < msg.n; seq++) {
      const part = session.chunks.get(seq);
      if (!part) {
        session.chunks.clear();
        return {
          kind: 'error',
          error: buildErrorPacket(msg.s, 'CHUNK_MISSING', `Brakuje paczki audio #${seq}.`),
        };
      }
      assembled.set(part, offset);
      offset += part.byteLength;
    }
    session.chunks.clear();

    this.lastCompleted = { sessionId: msg.s, chunkCount: msg.n };

    return {
      kind: 'complete',
      ack: buildAckPacket(msg.s, msg.n),
      session: {
        sessionId: session.sessionId,
        computerId: session.computerId,
        format: session.format,
        sampleRate: session.sampleRate,
        destination: 'voice',
        durationMs: msg.ms,
        chunkCount: msg.n,
        bytes: assembled,
      },
    };
  }

  handleCancel(msg: WatchCancelMessage): ReassemblerResult {
    if (this.active && this.active.sessionId === msg.s) {
      this.clearActive();
      return { kind: 'cancelled', sessionId: msg.s };
    }
    return { kind: 'ignored' };
  }

  dispose(): void {
    this.clearActive();
    this.lastCompleted = null;
  }

  private armTimeout(session: ActiveSession): void {
    if (session.timerId !== null) {
      this.timer.clearTimeout(session.timerId);
      session.timerId = null;
    }
    if (this.sessionTimeoutMs <= 0) return;
    session.timerId = this.timer.setTimeout(() => {
      if (this.active !== session) return;
      const sid = session.sessionId;
      this.clearActive();
      this.onTimeout?.(sid, buildErrorPacket(sid, 'SESSION_TIMEOUT', 'Przekroczono czas przesyłania nagrania z zegarka.'));
    }, this.sessionTimeoutMs);
  }

  private clearActive(): void {
    if (!this.active) return;
    if (this.active.timerId !== null) {
      this.timer.clearTimeout(this.active.timerId);
      this.active.timerId = null;
    }
    this.active.chunks.clear();
    this.active = null;
  }
}
