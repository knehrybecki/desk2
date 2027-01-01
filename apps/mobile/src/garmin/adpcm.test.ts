import { describe, expect, it } from 'vitest';
import {
  AdpcmDecodeError,
  decodeAdpcmFrame,
  decodeAdpcmFrameF32,
  decodeAdpcmStream,
  encodeAdpcmFrame,
  encodeWavPcm16Mono,
  isOggContainer,
  resamplePcm16Linear,
  WATCH_ADPCM_FRAME_BYTES,
} from './adpcm';

function sinePcm16(length: number, sampleRate: number, freqHz = 440, amplitude = 12000): Int16Array {
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude);
  }
  return out;
}

describe('Garmin 4-bit IMA ADPCM codec (Plan B)', () => {
  it('round-trips even and odd sample counts matching AudioCaptureManager.mc framing', () => {
    for (const count of [1, 2, 3, 17, 320, 2048]) {
      const input = sinePcm16(count, 8000, 400, 10000);
      const state = { stepIndex: 0 };
      const encoded = encodeAdpcmFrame(input, state);

      const expectedOdd = (count - 1) % 2 === 1 ? 1 : 0;
      expect(encoded.byteLength).toBe(4 + Math.ceil((count - 1) / 2));
      expect(encoded[3]).toBe(expectedOdd);

      const decoded = decodeAdpcmFrame(encoded);
      expect(decoded.length).toBe(count);
      // First sample is stored verbatim as i16 LE predictor.
      expect(decoded[0]).toBe(input[0]);

      // After initial step-index ramp-up from index=0 (first ~8 samples), steady-state quantization error stays low.
      if (count >= 32) {
        let steadyMaxErr = 0;
        for (let i = 10; i < count; i++) {
          steadyMaxErr = Math.max(steadyMaxErr, Math.abs(decoded[i]! - input[i]!));
        }
        expect(steadyMaxErr).toBeLessThan(1200);
      }
    }
  });

  it('decodes multi-window concatenated 1028-byte ADPCM streams from AudioCaptureManager.mc', () => {
    // Watch captures windowBytes = 4096 PCM16 LE (2048 samples) -> 1028 B frame, plus a shorter final window.
    const w1 = sinePcm16(2048, 8000, 350, 9000);
    const w2 = sinePcm16(2048, 8000, 500, 8000);
    const w3 = sinePcm16(513, 8000, 300, 7000);

    const encState = { stepIndex: 0 };
    const f1 = encodeAdpcmFrame(w1, encState);
    const f2 = encodeAdpcmFrame(w2, encState);
    const f3 = encodeAdpcmFrame(w3, encState);

    expect(f1.byteLength).toBe(WATCH_ADPCM_FRAME_BYTES);
    expect(f2.byteLength).toBe(WATCH_ADPCM_FRAME_BYTES);

    const stream = new Uint8Array(f1.byteLength + f2.byteLength + f3.byteLength);
    stream.set(f1, 0);
    stream.set(f2, f1.byteLength);
    stream.set(f3, f1.byteLength + f2.byteLength);

    const decoded = decodeAdpcmStream(stream);
    expect(decoded.length).toBe(2048 + 2048 + 513);
    expect(decoded[0]).toBe(w1[0]);
    expect(decoded[2048]).toBe(w2[0]);
    expect(decoded[4096]).toBe(w3[0]);
  });

  it('produces normalized Float32 samples in [-1, 1] and rejects malformed ADPCM headers', () => {
    const frame = encodeAdpcmFrame(new Int16Array([16384, -16384, 8192, -8192]));
    const f32 = decodeAdpcmFrameF32(frame);
    expect(f32.length).toBe(4);
    expect(f32[0]).toBeCloseTo(0.5, 4);
    for (const s of f32) {
      expect(s).toBeGreaterThanOrEqual(-1);
      expect(s).toBeLessThanOrEqual(1);
    }

    // Too short
    expect(() => decodeAdpcmFrame(new Uint8Array([1, 2, 3]))).toThrow(AdpcmDecodeError);
    // step_index > 88
    expect(() => decodeAdpcmFrame(new Uint8Array([0, 0, 89, 0, 0]))).toThrow(AdpcmDecodeError);
    // odd_flag > 1
    expect(() => decodeAdpcmFrame(new Uint8Array([0, 0, 0, 2, 0]))).toThrow(AdpcmDecodeError);
    // odd_flag = 1 with zero nibble bytes
    expect(() => decodeAdpcmFrame(new Uint8Array([0, 0, 0, 1]))).toThrow(AdpcmDecodeError);
  });

  it('resamples 8 kHz PCM16 to 16 kHz, encodes valid RIFF/WAVE, and detects Ogg containers', () => {
    const pcm8 = new Int16Array([0, 1000, 2000, 1000]);
    const pcm16 = resamplePcm16Linear(pcm8, 8000, 16000);
    expect(pcm16.length).toBe(8);
    expect(pcm16[0]).toBe(0);
    expect(pcm16[1]).toBe(500);
    expect(pcm16[2]).toBe(1000);

    const wav = encodeWavPcm16Mono(pcm16, 16000);
    expect(wav.byteLength).toBe(44 + pcm16.length * 2);
    expect(String.fromCharCode(...wav.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...wav.slice(8, 12))).toBe('WAVE');
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000); // 16 kHz
    expect(view.getUint32(40, true)).toBe(pcm16.length * 2);

    expect(isOggContainer(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00]))).toBe(true);
    expect(isOggContainer(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).toBe(false);
  });
});
