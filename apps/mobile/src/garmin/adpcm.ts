/**
 * 4-bit IMA ADPCM codec matching 1:1:
 * - `apps/garmin/source/AudioCaptureManager.mc` (`ImaAdpcmEncoder`, Plan B)
 * - `apps/desktop/src-tauri/src/remote_audio.rs` (`encode_adpcm` / `decode_adpcm_f32`)
 *
 * Frame layout:
 *   [predictor: i16 LE (2 B)][step_index: u8 (1 B)][odd_flag: u8 (1 B)][packed 4-bit nibbles...]
 *   Low nibble first (`byte & 0x0F`), then high nibble (`(byte >> 4) & 0x0F`).
 *   If `odd_flag === 1`, the final high nibble is unused padding.
 */

export const IMA_INDEX_TABLE: readonly number[] = [
  -1, -1, -1, -1, 2, 4, 6, 8,
  -1, -1, -1, -1, 2, 4, 6, 8,
];

export const IMA_STEP_TABLE: readonly number[] = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
  34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143,
  157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658,
  724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
  3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899,
  15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

/**
 * In `AudioCaptureManager.mc`, Plan B captures `windowBytes = 4096` bytes of PCM16 LE (2048 samples)
 * per callback, which encodes to `4 + ceil((2048 - 1) / 2) = 1028` bytes per ADPCM frame.
 */
export const WATCH_ADPCM_WINDOW_PCM_BYTES = 4096;
export const WATCH_ADPCM_FRAME_BYTES = 4 + Math.ceil((WATCH_ADPCM_WINDOW_PCM_BYTES / 2 - 1) / 2); // 1028

export interface AdpcmEncoderState {
  stepIndex: number;
}

export class AdpcmDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdpcmDecodeError';
  }
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Encodes mono 16-bit signed PCM samples into a self-contained IMA ADPCM frame matching
 * `AudioCaptureManager.mc` and `remote_audio.rs` bit-for-bit.
 */
export function encodeAdpcmFrame(samples: Int16Array, state: AdpcmEncoderState = { stepIndex: 0 }): Uint8Array {
  if (samples.length === 0) return new Uint8Array(0);

  const firstSample = samples[0]!;
  let predictor = firstSample;
  let index = clamp(state.stepIndex, 0, 88);

  const rest = samples.length - 1;
  const oddFlag = rest % 2 === 1 ? 1 : 0;
  const out = new Uint8Array(4 + Math.ceil(rest / 2));

  out[0] = firstSample & 0xff;
  out[1] = (firstSample >> 8) & 0xff;
  out[2] = index & 0xff;
  out[3] = oddFlag;

  let outPos = 4;
  let hasPending = false;
  let pendingNibble = 0;

  for (let i = 1; i < samples.length; i++) {
    const sample = samples[i]!;
    const step = IMA_STEP_TABLE[index]!;
    let diff = sample - predictor;
    let nibble = 0;
    if (diff < 0) {
      nibble = 8;
      diff = -diff;
    }
    let delta = step >> 3;
    if (diff >= step) {
      nibble |= 4;
      diff -= step;
      delta += step;
    }
    if (diff >= (step >> 1)) {
      nibble |= 2;
      diff -= step >> 1;
      delta += step >> 1;
    }
    if (diff >= (step >> 2)) {
      nibble |= 1;
      delta += step >> 2;
    }

    if ((nibble & 8) !== 0) {
      predictor -= delta;
    } else {
      predictor += delta;
    }
    predictor = clamp(predictor, -32768, 32767);
    index = clamp(index + IMA_INDEX_TABLE[nibble]!, 0, 88);

    if (hasPending) {
      out[outPos++] = (pendingNibble | (nibble << 4)) & 0xff;
      hasPending = false;
    } else {
      pendingNibble = nibble;
      hasPending = true;
    }
  }

  if (hasPending && outPos < out.length) {
    out[outPos] = pendingNibble & 0xff;
  }

  state.stepIndex = index;
  return out;
}

function hasValidHeaderAt(buf: Uint8Array, offset: number, frameLength: number): boolean {
  if (frameLength < 4 || offset + frameLength > buf.length) return false;
  const stepIndex = buf[offset + 2]!;
  const oddFlag = buf[offset + 3]!;
  if (stepIndex > 88 || oddFlag > 1) return false;
  if (oddFlag === 1 && frameLength === 4) return false;
  return true;
}

/**
 * Decodes a single self-contained 4-bit IMA ADPCM frame into signed 16-bit PCM mono samples.
 * Strictly validates header fields and bounds.
 */
export function decodeAdpcmFrame(packet: Uint8Array): Int16Array {
  if (packet.byteLength < 4) {
    throw new AdpcmDecodeError('ADPCM frame shorter than 4-byte header');
  }
  const lo = packet[0]!;
  const hi = packet[1]!;
  let rawPredictor = lo | (hi << 8);
  if (rawPredictor >= 32768) rawPredictor -= 65536;
  let predictor = rawPredictor;

  let index = packet[2]!;
  const oddFlag = packet[3]!;
  if (index > 88 || oddFlag > 1) {
    throw new AdpcmDecodeError(`Invalid ADPCM header (index=${index}, oddFlag=${oddFlag})`);
  }

  const nibbleByteCount = packet.byteLength - 4;
  const totalNibbles = nibbleByteCount * 2;
  if (oddFlag === 1 && totalNibbles === 0) {
    throw new AdpcmDecodeError('Invalid ADPCM oddFlag on empty nibble payload');
  }
  const sampleNibbles = oddFlag === 1 ? totalNibbles - 1 : totalNibbles;
  const out = new Int16Array(1 + sampleNibbles);
  out[0] = predictor;

  let emitted = 0;
  for (let byteIdx = 4; byteIdx < packet.byteLength; byteIdx++) {
    const byte = packet[byteIdx]!;
    for (let shift = 0; shift <= 4; shift += 4) {
      if (emitted >= sampleNibbles) break;
      const nibble = (byte >> shift) & 0x0f;
      const step = IMA_STEP_TABLE[index]!;
      let delta = step >> 3;
      if ((nibble & 4) !== 0) delta += step;
      if ((nibble & 2) !== 0) delta += step >> 1;
      if ((nibble & 1) !== 0) delta += step >> 2;

      if ((nibble & 8) !== 0) {
        predictor -= delta;
      } else {
        predictor += delta;
      }
      predictor = clamp(predictor, -32768, 32767);
      index = clamp(index + IMA_INDEX_TABLE[nibble]!, 0, 88);
      emitted += 1;
      out[emitted] = predictor;
    }
  }

  return out;
}

/** Decodes a single self-contained IMA ADPCM frame into normalized Float32 samples in `[-1.0, 1.0]`. */
export function decodeAdpcmFrameF32(packet: Uint8Array): Float32Array {
  const pcm16 = decodeAdpcmFrame(packet);
  const out = new Float32Array(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) {
    out[i] = pcm16[i]! / 32768;
  }
  return out;
}

/** Decodes a sequence of self-contained IMA ADPCM frames and concatenates them into one PCM16 buffer. */
export function decodeAdpcmFrames(frames: readonly Uint8Array[]): Int16Array {
  const decoded = frames.map((f) => decodeAdpcmFrame(f));
  const totalSamples = decoded.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Int16Array(totalSamples);
  let offset = 0;
  for (const part of decoded) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Decodes reassembled ADPCM bytes received over BLE from `AudioCaptureManager.mc`.
 *
 * When the watch captures multiple fixed `windowBytes = 4096` windows, it concatenates consecutive
 * `WATCH_ADPCM_FRAME_BYTES` (1028 B) self-contained frames (plus an optional shorter final frame).
 * If the buffer is a single frame (`<= frameBytes`) or does not align with multi-frame boundaries,
 * it decodes the entire buffer as one self-contained ADPCM frame.
 */
export function decodeAdpcmStream(bytes: Uint8Array, frameBytes = WATCH_ADPCM_FRAME_BYTES): Int16Array {
  if (bytes.byteLength < 4) {
    throw new AdpcmDecodeError('ADPCM stream shorter than 4-byte header');
  }
  if (frameBytes >= 4 && bytes.byteLength > frameBytes) {
    const tailLen = bytes.byteLength % frameBytes;
    const validBoundaries = tailLen === 0 || tailLen >= 4;
    if (validBoundaries) {
      let allHeadersValid = true;
      for (let off = 0; off < bytes.byteLength; off += frameBytes) {
        const len = Math.min(frameBytes, bytes.byteLength - off);
        if (!hasValidHeaderAt(bytes, off, len)) {
          allHeadersValid = false;
          break;
        }
      }
      if (allHeadersValid) {
        const frames: Uint8Array[] = [];
        for (let off = 0; off < bytes.byteLength; off += frameBytes) {
          frames.push(bytes.subarray(off, Math.min(off + frameBytes, bytes.byteLength)));
        }
        return decodeAdpcmFrames(frames);
      }
    }
  }
  return decodeAdpcmFrame(bytes);
}

/** Linear mono PCM16 resampler (primarily 8 kHz -> 16 kHz for Desk TinyASR / phone STT). */
export function resamplePcm16Linear(samples: Int16Array, fromRate: number, toRate: number): Int16Array {
  if (samples.length === 0 || fromRate === toRate) {
    return new Int16Array(samples);
  }
  if (fromRate <= 0 || toRate <= 0) {
    throw new RangeError('Sample rates must be positive');
  }
  const outLength = Math.max(1, Math.round((samples.length * toRate) / fromRate));
  const out = new Int16Array(outLength);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = samples[Math.min(idx, samples.length - 1)]!;
    const s1 = samples[Math.min(idx + 1, samples.length - 1)]!;
    out[i] = clamp(Math.round(s0 + (s1 - s0) * frac), -32768, 32767);
  }
  return out;
}

/** Wraps mono 16-bit PCM into a standard 44-byte RIFF/WAVE container. */
export function encodeWavPcm16Mono(samples: Int16Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

  // "RIFF"
  wav[0] = 0x52; wav[1] = 0x49; wav[2] = 0x46; wav[3] = 0x46;
  view.setUint32(4, 36 + dataBytes, true);
  // "WAVE"
  wav[8] = 0x57; wav[9] = 0x41; wav[10] = 0x56; wav[11] = 0x45;
  // "fmt "
  wav[12] = 0x66; wav[13] = 0x6d; wav[14] = 0x74; wav[15] = 0x20;
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  // "data"
  wav[36] = 0x64; wav[37] = 0x61; wav[38] = 0x74; wav[39] = 0x61;
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, samples[i]!, true);
  }
  return wav;
}

/** Checks for the standard `"OggS"` capture pattern at the start of an Ogg/Opus container. */
export function isOggContainer(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  );
}
