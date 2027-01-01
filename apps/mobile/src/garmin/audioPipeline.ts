import { DeskRemoteError } from '../irohTransport';
import {
  AdpcmDecodeError,
  decodeAdpcmStream,
  encodeWavPcm16Mono,
  isOggContainer,
  resamplePcm16Linear,
} from './adpcm';
import type { GarminAudioFormat, GarminSampleRate } from './protocol';
import type { AssembledAudioSession } from './reassembler';
import type { GarminComputerEntry } from './router';

export interface PreparedGarminAudio {
  format: GarminAudioFormat;
  sampleRate: GarminSampleRate;
  durationMs: number;
  rawBytes: Uint8Array;
  /** Decoded mono PCM16 samples at `sampleRate` (always populated for `adpcm`, optional for `opus`). */
  pcm16?: Int16Array;
  /** Mono PCM16 resampled to 16 kHz for Desk TinyASR / phone STT (populated when `pcm16` exists). */
  pcm16At16k?: Int16Array;
  /** 16 kHz mono RIFF/WAVE bytes ready for desktop or phone STT engines (populated when `pcm16` exists). */
  wavBytes?: Uint8Array;
}

export class AudioPreparationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioPreparationError';
  }
}

export interface PrepareAudioOptions {
  /** Optional native/JS Ogg/Opus -> PCM16 decoder; when absent, raw Ogg/Opus bytes are forwarded as-is. */
  decodeOpus?: (oggBytes: Uint8Array, sampleRate: GarminSampleRate) => Int16Array;
}

/**
 * Prepares reassembled watch audio bytes for transcription:
 * - `"adpcm"` (Plan B from `AudioCaptureManager.mc`): decodes 4-bit IMA ADPCM -> PCM16,
 *   resamples 8 kHz -> 16 kHz when needed, and packages a 16 kHz mono WAV buffer.
 * - `"opus"`: validates non-empty Ogg/Opus container (`"OggS"` magic) and optionally decodes
 *   via an injected decoder while preserving `rawBytes` for desktop/native Opus decoding.
 */
export function prepareGarminAudio(
  session: Pick<AssembledAudioSession, 'format' | 'sampleRate' | 'durationMs' | 'bytes'>,
  options: PrepareAudioOptions = {},
): PreparedGarminAudio {
  if (session.bytes.byteLength === 0) {
    throw new AudioPreparationError('Pusty bufor audio z zegarka.');
  }

  if (session.format === 'adpcm') {
    let pcm16: Int16Array;
    try {
      pcm16 = decodeAdpcmStream(session.bytes);
    } catch (err) {
      const msg = err instanceof AdpcmDecodeError ? err.message : 'Uszkodzony strumień IMA ADPCM.';
      throw new AudioPreparationError(msg);
    }
    const pcm16At16k =
      session.sampleRate === 16000 ? pcm16 : resamplePcm16Linear(pcm16, session.sampleRate, 16000);
    const wavBytes = encodeWavPcm16Mono(pcm16At16k, 16000);
    return {
      format: 'adpcm',
      sampleRate: session.sampleRate,
      durationMs: session.durationMs,
      rawBytes: session.bytes,
      pcm16,
      pcm16At16k,
      wavBytes,
    };
  }

  // Ogg/Opus
  if (!isOggContainer(session.bytes)) {
    throw new AudioPreparationError('Nieprawidłowy nagłówek kontenera Ogg/Opus.');
  }
  const pcm16 = options.decodeOpus ? options.decodeOpus(session.bytes, session.sampleRate) : undefined;
  const pcm16At16k =
    pcm16 && session.sampleRate !== 16000
      ? resamplePcm16Linear(pcm16, session.sampleRate, 16000)
      : pcm16;
  const wavBytes = pcm16At16k ? encodeWavPcm16Mono(pcm16At16k, 16000) : undefined;

  return {
    format: 'opus',
    sampleRate: session.sampleRate,
    durationMs: session.durationMs,
    rawBytes: session.bytes,
    ...(pcm16 ? { pcm16, pcm16At16k, wavBytes } : {}),
  };
}

export interface GarminTranscriber {
  transcribe(audio: PreparedGarminAudio, target: GarminComputerEntry, signal: AbortSignal): Promise<string>;
}

export interface TranscriberCascadeOptions {
  /** Primary STT: sends audio to the SELECTED desktop (TinyASR / Parakeet) over its encrypted transport. */
  desktopStt?: (audio: PreparedGarminAudio, target: GarminComputerEntry, signal: AbortSignal) => Promise<string>;
  /** Fallback STT on the phone when the selected desktop lacks STT support or an ASR model. */
  phoneStt?: (audio: PreparedGarminAudio, signal: AbortSignal) => Promise<string>;
}

function isFallbackableDesktopSttError(error: unknown): boolean {
  if (error instanceof DeskRemoteError) {
    return (
      error.code === 'no_call' ||
      error.code === 'unavailable' ||
      error.code === 'unsupported' ||
      error.code === 'bad_request'
    );
  }
  return false;
}

/**
 * Composes desktop STT (on the SELECTED computer only — never another PC) with an optional
 * on-phone STT fallback matching `apps/mobile/src/useDictation.ts` fallback rules:
 * - Hard transport/auth errors (`unreachable`, `timeout`, `locked`, `unauthorized`) are NOT
 *   swallowed: they propagate so the watch shows the accurate error for the selected computer.
 * - Capability gaps (`unsupported`, `unavailable`, `no_call`, or absent desktop STT hook) fall
 *   back cleanly to phone STT when configured.
 */
export function createGarminTranscriber(options: TranscriberCascadeOptions = {}): GarminTranscriber {
  return {
    async transcribe(audio, target, signal) {
      if (signal.aborted) return '';

      const runDesktop =
        options.desktopStt ??
        (target.transport.transcribeAudio
          ? (prepared: PreparedGarminAudio, entry: GarminComputerEntry) =>
              entry.transport.transcribeAudio!({
                format: prepared.format,
                sampleRate: prepared.sampleRate,
                rawBytes: prepared.rawBytes,
                pcm16At16k: prepared.pcm16At16k,
                wavBytes: prepared.wavBytes,
              })
          : undefined);

      if (runDesktop) {
        try {
          return await runDesktop(audio, target, signal);
        } catch (err) {
          if (signal.aborted) return '';
          if (!options.phoneStt || !isFallbackableDesktopSttError(err)) {
            throw err;
          }
        }
      }

      if (signal.aborted) return '';
      if (options.phoneStt) {
        return await options.phoneStt(audio, signal);
      }

      throw new DeskRemoteError(
        'unavailable',
        'Rozpoznawanie mowy z pliku audio nie jest jeszcze skonfigurowane dla tego komputera.',
      );
    },
  };
}
